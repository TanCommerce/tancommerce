import { catalogCurrencies } from "./catalog-currency-prices.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { createHash, randomBytes } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { cartId, getCart, loadCatalogSelection } from "./cart-store.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  abandonedCartReminderCollection,
  cartCollection,
  checkoutAttemptCollection,
} from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { validateCommerce } from "./validation.ts";

export type AbandonedCartOptions = {
  origin: string;
  delayMinutes?: number;
  linkLifetimeMinutes?: number;
};

const context = systemContext("manage a shopper's private abandoned cart reminder");
const collection = abandonedCartReminderCollection.name;
const phase = z.enum(["pending", "claimed", "closed"]);
const consent = z.object({
  email: z.email().max(254),
  revision: z.int().positive(),
  at: z.int().nonnegative(),
});
const lines = z
  .array(
    z.object({
      variantId: z.string().min(1),
      quantity: z.int().positive(),
      attributeTermIds: variationTermIdsSchema.optional(),
    }),
  )
  .min(1)
  .max(500);
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const revision = z.int().nonnegative();
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");

function settings(options: AbandonedCartOptions) {
  const origin = new URL(options.origin);
  if (origin.protocol !== "https:" || origin.origin !== options.origin) {
    throw new Error("Abandoned cart recovery requires a canonical HTTPS origin.");
  }
  return {
    origin: origin.origin,
    delay:
      z
        .int()
        .min(1)
        .max(43_200)
        .parse(options.delayMinutes ?? 240) * 60_000,
    lifetime:
      z
        .int()
        .min(1)
        .max(43_200)
        .parse(options.linkLifetimeMinutes ?? 10_080) * 60_000,
  };
}

function unavailable() {
  return new CmsError("This cart recovery link is unavailable.", "NOT_FOUND");
}

async function saveReminder(
  storeId: string,
  id: string,
  prior: IndexedDocumentRecord | null,
  state: {
    phase: z.infer<typeof phase>;
    dueAt?: number;
    tokenDigest?: string;
    recovery?: z.infer<typeof consent>;
  },
) {
  await commitDocument(
    collection,
    id,
    { cartId: id, storeId, ...state, published: false },
    {
      ctx: context,
      expectedRevision: revision.parse(prior?.doc._revision ?? 0),
      expectedPendingVersion: 0,
    },
  );
}

async function eligibleCart(
  tx: StorageOps,
  id: string,
  evidence: z.infer<typeof consent>,
  now: number,
) {
  const cart = await tx.getDocument(cartCollection.name, id);
  if (
    !cart ||
    cart.deletedAt ||
    cart.doc.published !== false ||
    cart.doc._revision !== evidence.revision
  ) {
    return null;
  }
  const items = lines.safeParse(cart.doc.items);
  if (!items.success) {
    return null;
  }
  const checkouts = await tx.queryDocuments({
    collections: [checkoutAttemptCollection.name],
    where: [
      { field: "cartKey", value: id, scalar: true },
      {
        or: [
          { field: "reservationState", value: "held", scalar: true },
          {
            field: "placedAt",
            op: "gte",
            value: new Date(evidence.at).toISOString(),
            scalar: true,
          },
        ],
      },
    ],
    limit: 100,
  });
  if (
    checkouts.total > checkouts.items.length ||
    checkouts.items.some(
      ({ doc }) =>
        doc.paymentStatus === "paid" ||
        doc.paymentStatus === "no_payment_required" ||
        (doc.reservationState === "held" &&
          typeof doc.expiresAt === "number" &&
          doc.expiresAt > now),
    )
  ) {
    return null;
  }
  return {
    items: items.data,
    selectedCurrency: catalogCurrencies.find((currency) => currency === cart.doc.selectedCurrency),
  };
}

export function abandonedCartOperations(
  storeId: string,
  options: AbandonedCartOptions,
  requireOwner: (request: Request) => string | null | Promise<string | null>,
  extensions?: Array<CommerceValidationExtension>,
) {
  const config = settings(options);
  return [
    defineOp({
      name: "tancommerceSetAbandonedCartConsent",
      method: "POST",
      access: "public",
      description: "Opt your current cart in or out of a recovery reminder.",
      input: z.discriminatedUnion("optIn", [
        z.strictObject({ optIn: z.literal(true), email: z.email().max(254) }),
        z.strictObject({ optIn: z.literal(false) }),
      ]),
      async run(input, ctx) {
        const request = ctx.request;
        const owner =
          request &&
          ["api", "human"].includes(ctx.actor) &&
          !ctx.session.agent &&
          !ctx.session.scope?.apiKeyId &&
          (await requireOwner(request));
        if (!owner) {
          throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
        }
        const id = cartId(storeId, owner);
        const storage = await getCheckoutStorage();
        await storage.transaction(async (tx) => {
          const prior = await tx.getDocument(collection, id);
          if (!input.optIn) {
            if (prior && !prior.deletedAt) {
              await saveReminder(storeId, id, prior, { phase: "closed" });
            }
            return;
          }
          const cart = await tx.getDocument(cartCollection.name, id);
          if (!cart || cart.deletedAt || !lines.safeParse(cart.doc.items).success) {
            throw new CmsError("Add an item before opting in.", "CONFLICT");
          }
          const cartRevision = consent.shape.revision.parse(cart.doc._revision);
          const earlier = consent.safeParse(prior?.doc.recovery);
          if (earlier.success && earlier.data.revision === cartRevision) {
            return;
          }
          const at = Date.now();
          await saveReminder(storeId, id, prior, {
            phase: "pending",
            dueAt: at + config.delay,
            recovery: { email: input.email, revision: cartRevision, at },
          });
        });
        return { updated: true };
      },
    }),
    defineOp({
      name: "tancommerceRedeemAbandonedCart",
      method: "POST",
      access: "public",
      description: "Redeem a private recovery link into the current shopper session.",
      input: z.strictObject({ token, optOut: z.boolean().optional() }),
      async run(input, ctx) {
        const request = ctx.request;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          ctx.session.agent ||
          ctx.session.scope?.apiKeyId
        ) {
          throw unavailable();
        }
        const owner = input.optOut ? null : await requireOwner(request);
        if (!input.optOut && !owner) {
          throw unavailable();
        }
        const storage = await getCheckoutStorage();
        const secretDigest = digest(input.token);
        await storage.transaction(async (tx) => {
          const matches = await tx.queryDocuments({
            collections: [collection],
            where: [
              { field: "storeId", value: storeId },
              { field: "tokenDigest", value: secretDigest },
            ],
            limit: 2,
          });
          const match = matches.items.length === 1 ? matches.items[0] : undefined;
          const row = match ? await tx.getDocument(collection, match.id) : null;
          const evidence = consent.safeParse(row?.doc.recovery);
          const now = Date.now();
          if (
            !row ||
            row.deletedAt ||
            row.doc.phase !== "claimed" ||
            row.doc.tokenDigest !== secretDigest ||
            !evidence.success ||
            typeof row.doc.dueAt !== "number" ||
            row.doc.dueAt <= now
          ) {
            throw unavailable();
          }
          if (owner) {
            const source = await eligibleCart(tx, row.id, evidence.data, now);
            if (!source) {
              throw unavailable();
            }
            const targetId = cartId(storeId, owner);
            const target = await tx.getDocument(cartCollection.name, targetId);
            if (
              targetId !== row.id &&
              target &&
              (!Array.isArray(target.doc.items) || target.doc.items.length > 0)
            ) {
              throw new CmsError(
                "Empty your current cart before restoring another cart.",
                "CONFLICT",
              );
            }
            const items = [];
            const quantities = new Map<string, number>();
            for (const line of source.items) {
              const current = await loadCatalogSelection(line.variantId, line.quantity, {
                attributeTermIds: line.attributeTermIds,
                transaction: tx,
                requestedCurrency: source.selectedCurrency,
              });
              const quantity =
                (quantities.get(current.item.productId) ?? 0) + current.item.quantity;
              if (
                (current.soldIndividually && quantity > 1) ||
                (items.length && items[0].currency !== current.item.currency)
              ) {
                throw new CmsError("The saved items cannot be combined in a cart.", "CONFLICT");
              }
              quantities.set(current.item.productId, quantity);
              items.push(current.item);
            }
            await validateCommerce(extensions, "cart", items, request);
            await commitDocument(
              cartCollection.name,
              targetId,
              {
                items,
                ...(source.selectedCurrency ? { selectedCurrency: source.selectedCurrency } : null),
                published: false,
              },
              {
                ctx: context,
                expectedRevision: revision.parse(target?.doc._revision ?? 0),
                expectedPendingVersion: 0,
              },
            );
            if (targetId !== row.id) {
              await commitDocument(
                cartCollection.name,
                row.id,
                { items: [], published: false },
                {
                  ctx: context,
                  expectedRevision: evidence.data.revision,
                  expectedPendingVersion: 0,
                },
              );
            }
          }
          await saveReminder(storeId, row.id, row, { phase: "closed" });
        });
        return owner ? await getCart(storeId, owner) : { updated: true };
      },
    }),
  ];
}

/** Invoke from the host scheduler. A claimed send is never repeated after an ambiguous response. */
export async function sendAbandonedCartReminders(
  storeId: string,
  options: AbandonedCartOptions,
  now = Date.now(),
) {
  const config = settings(options);
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    return { sent: 0, failed: 0 };
  }
  const storage = await getCheckoutStorage();
  const due = await storage.queryDocuments({
    collections: [collection],
    where: [
      { field: "storeId", value: storeId },
      { field: "phase", value: "pending" },
      { field: "dueAt", op: "lte", value: now },
    ],
    limit: 100,
  });
  let sent = 0;
  let failed = 0;
  for (const { id } of due.items) {
    const secret = randomBytes(32).toString("base64url");
    const tokenDigest = digest(secret);
    const claim = await storage.transaction(async (tx) => {
      const row = await tx.getDocument(collection, id);
      const evidence = consent.safeParse(row?.doc.recovery);
      if (
        !row ||
        row.deletedAt ||
        row.doc.phase !== "pending" ||
        row.doc.storeId !== storeId ||
        typeof row.doc.dueAt !== "number" ||
        row.doc.dueAt > now ||
        !evidence.success
      ) {
        return null;
      }
      if (!(await eligibleCart(tx, id, evidence.data, now))) {
        await saveReminder(storeId, id, row, { phase: "closed" });
        return null;
      }
      await saveReminder(storeId, id, row, {
        phase: "claimed",
        dueAt: now + config.lifetime,
        tokenDigest,
        recovery: evidence.data,
      });
      return evidence.data;
    });
    if (!claim) {
      continue;
    }
    const [current, items] = await storage.transaction(async (tx) =>
      Promise.all([tx.getDocument(collection, id), eligibleCart(tx, id, claim, now)]),
    );
    if (!current || current.deletedAt || current.doc.tokenDigest !== tokenDigest || !items) {
      continue;
    }
    const restore = `${config.origin}/cart/recover#${secret}`;
    const optOut = `${config.origin}/cart/recover#opt-out:${secret}`;
    try {
      await adapter.send({
        to: claim.email,
        subject: "You left items in your cart",
        text: `Restore your cart: ${restore}\n\nStop this reminder and disable its link: ${optOut}`,
        idempotencyKey: `tancommerce-cart-reminder-${tokenDigest}`,
      });
      sent++;
    } catch {
      failed++;
    }
  }
  return { sent, failed };
}

import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutQuote } from "./checkout-quote.ts";
import type { CheckoutPricing } from "./checkout-quote.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { ucpCheckoutSessionCollection } from "./collections/index.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

const context = systemContext("manage private UCP checkout sessions");
const identifier = z.string().min(1).max(256);
const bindingSchema = z.strictObject({
  store: identifier,
  cartName: identifier,
  owner: identifier,
});
const itemsSchema = z
  .array(
    z.object({
      variantId: identifier,
      quantity: z.int().positive().safe(),
      attributeTermIds: variationTermIdsSchema.optional(),
    }),
  )
  .min(1)
  .max(100);
const recordSchema = z.object({
  bindingHash: z.hash("sha256"),
  state: z.enum(["active", "canceled", "expired"]),
  expiresAt: z.iso.datetime(),
  items: itemsSchema,
  _revision: z.int().positive(),
});

export type UcpCheckoutBinding = z.infer<typeof bindingSchema>;

function bindingHash(binding: UcpCheckoutBinding) {
  const { store, cartName, owner } = bindingSchema.parse(binding);
  return createHash("sha256")
    .update(JSON.stringify([store, cartName, owner]))
    .digest("hex");
}

function readRecord(doc: unknown) {
  const parsed = recordSchema.safeParse(doc);
  if (!parsed.success) {
    throw new CmsError("UCP checkout session is unavailable.", "INTERNAL");
  }
  return parsed.data;
}

async function findActive(storage: StorageOps, hash: string) {
  const matches = await storage.queryDocuments({
    collections: [ucpCheckoutSessionCollection.name],
    where: [
      { field: "bindingHash", value: hash, scalar: true },
      { field: "state", value: "active", scalar: true },
    ],
    limit: 2,
  });
  if (matches.items.length > 1) {
    throw new CmsError("Conflicting UCP checkout sessions.", "INTERNAL");
  }
  const previous = matches.items[0];
  if (!previous) {
    return null;
  }
  const record = readRecord(previous.doc);
  if (record.bindingHash !== hash || record.state !== "active") {
    throw new CmsError("UCP checkout session is unavailable.", "INTERNAL");
  }
  return { id: previous.id, record };
}

/**
 * Create or reuse the active handoff session for a host-authorized cart.
 * The host binds cartName and owner to the private cart and enforces eligibility.
 * No order, inventory reservation or payment is created here.
 */
export async function createUcpCheckoutSession(
  binding: UcpCheckoutBinding,
  expiresAt: string,
  pricing: CheckoutPricing,
) {
  const hash = bindingHash(binding);
  const expiry = z.iso.datetime().safeParse(expiresAt);
  if (!expiry.success || Date.parse(expiry.data) <= Date.now()) {
    throw new CmsError("Invalid UCP checkout expiry.", "CONFLICT");
  }
  const storage = await getCheckoutStorage();
  const active = await findActive(storage, hash);
  if (active && Date.parse(active.record.expiresAt) > Date.now()) {
    return {
      id: active.id,
      state: "active",
      expiresAt: active.record.expiresAt,
      items: active.record.items,
    } as const;
  }
  const quote = await getCheckoutQuote(binding.cartName, binding.owner, pricing);
  if (quote.items.some((item) => item.configuration || item.lineAdjustment)) {
    throw new CmsError("Configured products cannot be transferred to UCP checkout.", "CONFLICT");
  }
  if (!quote.items.length) {
    throw new CmsError("The cart is empty.", "CONFLICT");
  }
  const items = itemsSchema.parse(
    quote.items.map(({ variantId, quantity, attributeTermIds }) => ({
      variantId,
      quantity,
      ...(attributeTermIds ? { attributeTermIds } : null),
    })),
  );
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("UCP checkout locking is required.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(ucpCheckoutSessionCollection.name);
    const previous = await findActive(tx, hash);
    if (previous) {
      const record = previous.record;
      if (Date.parse(record.expiresAt) > Date.now()) {
        return {
          id: previous.id,
          state: "active",
          expiresAt: record.expiresAt,
          items: record.items,
        } as const;
      }
      await commitDocument(
        ucpCheckoutSessionCollection.name,
        previous.id,
        {
          bindingHash: hash,
          state: "expired",
          expiresAt: record.expiresAt,
          items: record.items,
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-ucp-checkout",
          expectedRevision: record._revision,
          expectedPendingVersion: 0,
        },
      );
    }
    const id = randomUUID();
    await commitDocument(
      ucpCheckoutSessionCollection.name,
      id,
      { bindingHash: hash, state: "active", expiresAt: expiry.data, items, published: false },
      {
        ctx: context,
        actor: "tancommerce-ucp-checkout",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    return { id, state: "active", expiresAt: expiry.data, items } as const;
  });
}

/** Return only sessions belonging to the host-verified cart and shopper. */
export async function getUcpCheckoutSession(binding: UcpCheckoutBinding, id: string) {
  const hash = bindingHash(binding);
  if (!z.uuid().safeParse(id).success) {
    return null;
  }
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(ucpCheckoutSessionCollection.name, id);
  if (!row || row.deletedAt || row.doc.bindingHash !== hash) {
    return null;
  }
  const record = readRecord(row.doc);
  if (record.state !== "active" || Date.parse(record.expiresAt) <= Date.now()) {
    return null;
  }
  return { id, state: "active", expiresAt: record.expiresAt, items: record.items } as const;
}

/** Cancel a private handoff. This does not cancel a paid order or payment. */
export async function cancelUcpCheckoutSession(binding: UcpCheckoutBinding, id: string) {
  const hash = bindingHash(binding);
  if (!z.uuid().safeParse(id).success) {
    return null;
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("UCP checkout locking is required.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(ucpCheckoutSessionCollection.name);
    const row = await tx.getDocument(ucpCheckoutSessionCollection.name, id);
    if (!row || row.deletedAt || row.doc.bindingHash !== hash) {
      return null;
    }
    const record = readRecord(row.doc);
    if (record.state !== "active" || Date.parse(record.expiresAt) <= Date.now()) {
      return null;
    }
    await commitDocument(
      ucpCheckoutSessionCollection.name,
      id,
      {
        bindingHash: hash,
        state: "canceled",
        expiresAt: record.expiresAt,
        items: record.items,
        published: false,
      },
      {
        ctx: context,
        actor: "tancommerce-ucp-checkout",
        expectedRevision: record._revision,
        expectedPendingVersion: 0,
      },
    );
    return { id, state: "canceled", expiresAt: record.expiresAt, items: record.items } as const;
  });
}

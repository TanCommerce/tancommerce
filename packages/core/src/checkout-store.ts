import { createHash } from "node:crypto";
import { CmsError, getCmsConfig, isCollectionReadOnly } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId, readOwnedCart } from "./cart-store.ts";
import { checkoutAdjustmentsSchema, priceCheckoutCart } from "./checkout-quote.ts";
import type { CheckoutPricing } from "./checkout-quote.ts";
import {
  catalogCurrencies,
  checkoutAttemptCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import type { CheckoutQuote, ConfirmedCheckout } from "./types.ts";

const context = systemContext("reserve stock for a verified TanCommerce shopper");
const reservationDuration = 15 * 60 * 1000;
const collection = checkoutAttemptCollection.name;
const uniqueChecks = new WeakMap<StorageAdapter, { fingerprint: string; ready: Promise<void> }>();
const emptyJsonObject = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;
const reservationSchema = z.object({
  cartKey: z.string(),
  expiresAt: z.int().positive(),
  couponCode: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(1).max(64).optional(),
  ),
  couponCodes: z.preprocess(
    (value) => (value === undefined || value === null || emptyJsonObject(value) ? [] : value),
    z.array(z.string().min(1).max(64)),
  ),
  couponUserKey: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(1).optional(),
  ),
  paymentStatus: z.enum(["pending", "paid", "failed", "expired"]).default("pending"),
  reservationState: z.enum(["held", "released", "consumed"]).default("held"),
  shopperKind: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["guest", "account"]).optional(),
  ),
  quote: z.object({
    version: z.hash("sha256"),
    currency: z.enum(catalogCurrencies),
    subtotal: z.int().nonnegative(),
    items: z.array(z.object({ variantId: z.string(), quantity: z.int().positive() })),
    adjustments: checkoutAdjustmentsSchema.optional(),
    payableAmount: z.int().positive().optional(),
    coupon: z
      .object({
        code: z.string().min(1).max(64),
        discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
        discount: z.int().nonnegative(),
        lineDiscounts: z.array(
          z.object({ variantId: z.string().min(1), amount: z.int().nonnegative() }),
        ),
        ruleRevision: z.int().nonnegative().optional(),
        freeShipping: z.boolean().default(false),
        calculationMode: z.enum(["independent", "sequential"]).optional(),
        calculationPolicyRevision: z.int().nonnegative().optional(),
        calculationOrder: z.int().nonnegative().optional(),
        couponEnabledPolicyRevision: z.int().nonnegative().optional(),
      })
      .optional(),
    coupons: z
      .array(
        z.object({
          code: z.string().min(1).max(64),
          discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
          discount: z.int().nonnegative(),
          lineDiscounts: z.array(
            z.object({ variantId: z.string().min(1), amount: z.int().nonnegative() }),
          ),
          ruleRevision: z.int().nonnegative().optional(),
          freeShipping: z.boolean().default(false),
          calculationMode: z.enum(["independent", "sequential"]).optional(),
          calculationPolicyRevision: z.int().nonnegative().optional(),
          calculationOrder: z.int().nonnegative().optional(),
          couponEnabledPolicyRevision: z.int().nonnegative().optional(),
        }),
      )
      .optional(),
  }),
});

export function readReservation(doc: unknown) {
  const record = reservationSchema.safeParse(doc);
  if (!record.success) {
    throw new CmsError("The stock reservation could not be read.", "INTERNAL");
  }
  return record.data;
}

function confirmation(
  id: string,
  {
    expiresAt,
    quote,
  }: {
    expiresAt: number;
    quote: Pick<CheckoutQuote, "version" | "currency" | "subtotal"> &
      Partial<Pick<CheckoutQuote, "adjustments" | "payableAmount">>;
  },
): ConfirmedCheckout {
  const base = {
    id,
    status: "reserved" as const,
    expiresAt: new Date(expiresAt).toISOString(),
    quoteVersion: quote.version,
    currency: quote.currency,
    subtotal: quote.subtotal,
  };
  if (quote.adjustments && quote.payableAmount !== undefined) {
    return { ...base, adjustments: quote.adjustments, payableAmount: quote.payableAmount };
  }
  return base;
}

export async function getCheckoutStorage() {
  const storage = await getStorage();
  // The CMS Postgres adapter joins core reads and commits to this transaction
  // and acquires document locks across connections, including in PGlite.
  if (storage.name !== "postgres" || storage.transactionMode !== "atomic" || storage.readOnly) {
    throw new CmsError(
      "Configure writable CMS Postgres storage with atomic transactions and document locking for checkout.",
      "NOT_CONFIGURED",
    );
  }
  if (!storage.ensureUniqueIndexes) {
    throw new CmsError(
      "Configure checkout storage with database-enforced unique indexes.",
      "NOT_CONFIGURED",
    );
  }
  // Pass all writable CMS unique fields: the public adapter API reconciles its full index set.
  const specs = Object.values(getCmsConfig().collections)
    .filter((entry) => !isCollectionReadOnly(entry))
    .flatMap((entry) =>
      entry.fields
        .filter((field) => field.unique)
        .map((field) => ({
          collection: entry.name,
          field: field.name,
        })),
    )
    .sort((a, b) => a.collection.localeCompare(b.collection) || a.field.localeCompare(b.field));
  const fingerprint = JSON.stringify(specs);
  let check = uniqueChecks.get(storage);
  if (!check || check.fingerprint !== fingerprint) {
    const ensureUniqueIndexes = storage.ensureUniqueIndexes.bind(storage);
    check = { fingerprint, ready: Promise.resolve().then(() => ensureUniqueIndexes(specs)) };
    uniqueChecks.set(storage, check);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      check.ready,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Unique index readiness timed out")), 10_000);
      }),
    ]);
  } catch {
    if (uniqueChecks.get(storage) === check) {
      uniqueChecks.delete(storage);
    }
    throw new CmsError(
      "Checkout requires database-enforced unique indexes; check storage readiness and existing duplicates, then retry.",
      "NOT_CONFIGURED",
    );
  } finally {
    clearTimeout(timer);
  }
  return storage;
}

export async function confirmCheckout(
  name: string,
  owner: string,
  quoteVersion: string,
  requestId: string,
  pricing: CheckoutPricing,
  shopperKind?: "guest" | "account",
): Promise<ConfirmedCheckout> {
  const storage = await getCheckoutStorage();
  const cartKey = cartId(name, owner);
  const id = `checkout-${createHash("sha256")
    .update(JSON.stringify([cartKey, requestId.toLowerCase()]))
    .digest("hex")}`;
  return storage.transaction(async (tx) => {
    const cart = await readOwnedCart(name, owner);
    const previous = await tx.getDocument(collection, id);
    if (previous) {
      const reservation = readReservation(previous.doc);
      if (reservation.quote.version !== quoteVersion) {
        throw new CmsError("Use a new request ID to confirm a different quote.", "CONFLICT", {
          reason: "REQUEST_ID_REUSED",
        });
      }
      if (previous.deletedAt || reservation.expiresAt <= Date.now()) {
        throw new CmsError(
          "The reservation expired. Review a new quote to try again.",
          "CONFLICT",
          {
            reason: "RESERVATION_EXPIRED",
          },
        );
      }
      if (reservation.reservationState !== "held") {
        throw new CmsError("This checkout has already finished.", "CONFLICT");
      }
      return confirmation(id, reservation);
    }

    // The adapter locks each set in document ID order. Read the public catalog
    // again through the CMS while those locks are held.
    const variantIds = cart.items.map(({ variantId }) => variantId);
    const variants = await tx.getDocuments(productVariantCollection.name, variantIds);
    const productIds = variants.flatMap(({ doc }) =>
      typeof doc.product === "string" ? [doc.product] : [],
    );
    await tx.getDocuments(productCollection.name, productIds);
    const extensions = [...(pricing.validationExtensions ?? [])].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    for (const extension of extensions) {
      await extension.lockForCheckout?.(tx);
    }
    await pricing.marketplace?.lockForCheckout(tx);
    const { quote, inventory, marketplaceAllocation } = await priceCheckoutCart(name, owner, cart, {
      ...pricing,
      transaction: tx,
    });
    if (quote.version !== quoteVersion) {
      throw new CmsError("Your cart or its prices changed. Review the current quote.", "CONFLICT", {
        reason: "QUOTE_CHANGED",
      });
    }

    const now = Date.now();
    const active = await tx.queryDocuments({
      collections: [collection],
      where: [
        { field: "expiresAt", op: "gt", value: now },
        {
          or: [
            { field: "cartKey", value: cartKey, scalar: true },
            { field: "variantIds", op: "in", value: variantIds },
          ],
        },
      ],
    });
    for (const { doc } of active.items) {
      const reservation = readReservation(doc);
      if (reservation.reservationState !== "held") {
        continue;
      }
      if (reservation.cartKey === cartKey) {
        throw new CmsError("This cart already has an active stock reservation.", "CONFLICT", {
          reason: "CART_ALREADY_RESERVED",
        });
      }
      for (const { variantId, quantity } of reservation.quote.items) {
        const available = inventory.get(variantId);
        if (available !== undefined && available !== null) {
          inventory.set(variantId, Math.max(0, available - quantity));
        }
      }
    }
    for (const { variantId, quantity } of quote.items) {
      const available = inventory.get(variantId);
      if (available === null) {
        continue;
      }
      if (available === undefined) {
        throw new CmsError("Stock could not be read.", "INTERNAL");
      }
      if (available < quantity) {
        throw new CmsError("Some items are already reserved. Review your cart.", "CONFLICT", {
          reason: "STOCK_UNAVAILABLE",
        });
      }
      inventory.set(variantId, available - quantity);
    }

    const expiresAt = now + reservationDuration;
    const appliedCoupons = quote.coupons ?? (quote.coupon ? [quote.coupon] : []);
    const appliedCouponCodes = appliedCoupons.map(({ code }) => code);
    const attempt = {
      cartKey,
      expiresAt,
      variantIds,
      quote,
      ...(appliedCouponCodes.length > 0
        ? {
            couponCode: appliedCouponCodes[0],
            couponCodes: appliedCouponCodes,
            couponUserKey: cartKey,
          }
        : null),
    };
    if (marketplaceAllocation) {
      Object.assign(attempt, { marketplaceAllocation, marketplaceEnabled: true });
    }
    if (shopperKind) {
      Object.assign(attempt, { shopperKind });
    }
    await commitDocument(
      collection,
      id,
      { ...attempt, published: false },
      {
        actor: "tancommerce-checkout",
        expectedRevision: 0,
        expectedPendingVersion: 0,
        ctx: context,
      },
    );
    return confirmation(id, attempt);
  });
}

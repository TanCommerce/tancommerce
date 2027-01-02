import { checkoutShippingStreetSchema } from "./checkout-destination.ts";
import { assertGuestCheckoutAllowed } from "./guest-checkout-settings.ts";
import { createHash } from "node:crypto";
import { CmsError, getCmsConfig, isCollectionReadOnly } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { shopperQuote } from "./shopper-quote.ts";
import { storedCheckoutNoteSchema } from "./checkout-note.ts";
import { cartId, readOwnedCart } from "./cart-store.ts";
import { lockCheckoutCoupons } from "./coupon.ts";
import { checkoutAdjustmentsSchema, priceCheckoutCart } from "./checkout-quote.ts";
import { requireReservedSellingCountry } from "./store-selling-countries.ts";
import type { CheckoutPricing } from "./checkout-quote.ts";
import {
  cartCollection,
  catalogCurrencies,
  checkoutAttemptCollection,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import type { CheckoutQuote, ConfirmedCheckout } from "./types.ts";
import { loadStoreStockHoldSettings } from "./stock-hold-settings.ts";
import { canRepresentStockHoldExpiry } from "./stock-hold-schema.ts";
import { allocateStockPools } from "./stock-pool-allocation.ts";
import { checkoutDownloadSnapshotSchema } from "./download-settings.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { issueDownloadGrants } from "./download-grants.ts";
import {
  attachOrderCostSnapshot,
  buildOrderCostSnapshot,
  orderCostSnapshotSchema,
} from "./cogs.ts";

const context = systemContext("reserve stock for a verified TanCommerce shopper");
const minute = 60_000;
const collection = checkoutAttemptCollection.name;
const uniqueChecks = new WeakMap<StorageAdapter, { fingerprint: string; ready: Promise<void> }>();
const emptyJsonObject = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;
const reservationSchema = z.object({
  cartKey: z.string(),
  customerNote: storedCheckoutNoteSchema,
  placedAt: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.iso.datetime().optional(),
  ),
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
  paymentStatus: z
    .enum(["pending", "paid", "failed", "expired", "no_payment_required"])
    .default("pending"),
  reservationState: z.enum(["held", "released", "consumed"]).default("held"),
  stockReservations: z.preprocess(
    (value) => (emptyJsonObject(value) ? undefined : value),
    z
      .array(
        z.object({
          variantId: z.string().min(1),
          stockProductId: z.string().min(1).optional(),
          reservedQuantity: z.int().nonnegative().safe(),
          backorderedQuantity: z.int().nonnegative().safe(),
          backorders: z.enum(["no", "notify", "allow"]),
        }),
      )
      .optional(),
  ),
  shopperKind: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["guest", "account"]).optional(),
  ),
  downloadSnapshot: z.preprocess(
    (value) =>
      value === undefined || value === null || emptyJsonObject(value) ? undefined : value,
    z.array(checkoutDownloadSnapshotSchema).max(100).optional(),
  ),
  orderCostSnapshot: z.preprocess(
    (value) => (emptyJsonObject(value) ? undefined : value),
    orderCostSnapshotSchema.optional(),
  ),
  quote: z.object({
    version: z.hash("sha256"),
    currency: z.enum(catalogCurrencies),
    subtotal: z.int().nonnegative(),
    items: z.array(
      z.object({
        variantId: z.string(),
        productId: z.string().optional(),
        quantity: z.int().positive(),
        attributeTermIds: variationTermIdsSchema.optional(),
        shopperHidden: z.literal(true).optional(),
      }),
    ),
    adjustments: checkoutAdjustmentsSchema.optional(),
    payableAmount: z.int().nonnegative().optional(),
    coupon: z
      .object({
        couponId: z.string().min(1).max(256).optional(),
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
          couponId: z.string().min(1).max(256).optional(),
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
  if (record.data.stockReservations) {
    const quoteQuantities = new Map<string, number>();
    for (const item of record.data.quote.items) {
      quoteQuantities.set(
        item.variantId,
        (quoteQuantities.get(item.variantId) ?? 0) + item.quantity,
      );
    }
    const seen = new Set<string>();
    for (const item of record.data.stockReservations) {
      const quoteQuantity = quoteQuantities.get(item.variantId);
      if (
        seen.has(item.variantId) ||
        quoteQuantity === undefined ||
        item.reservedQuantity + item.backorderedQuantity !== quoteQuantity ||
        (item.backorderedQuantity > 0 && item.backorders === "no")
      ) {
        throw new CmsError("The stock reservation could not be read.", "INTERNAL");
      }
      seen.add(item.variantId);
      if (
        item.stockProductId &&
        record.data.quote.items.some(
          (line) => line.variantId === item.variantId && line.productId !== item.stockProductId,
        )
      ) {
        throw new CmsError("The stock reservation could not be read.", "INTERNAL");
      }
    }
    if (seen.size !== quoteQuantities.size) {
      throw new CmsError("The stock reservation could not be read.", "INTERNAL");
    }
  }
  return record.data;
}

export function readStockReservations(
  reservation: ReturnType<typeof readReservation>,
): NonNullable<ReturnType<typeof readReservation>["stockReservations"]> {
  if (reservation.stockReservations) {
    return reservation.stockReservations;
  }
  const totals = new Map<string, number>();
  for (const item of reservation.quote.items) {
    totals.set(item.variantId, (totals.get(item.variantId) ?? 0) + item.quantity);
  }
  return [...totals].map(([variantId, reservedQuantity]) => ({
    variantId,
    reservedQuantity,
    backorderedQuantity: 0,
    backorders: "no" as const,
  }));
}

/** Count live stock holds from other carts so shopper notices match checkout allocation. */
export async function loadCompetingStockReservations(input: {
  cartKey: string;
  variantIds: ReadonlyArray<string>;
  stockProductIds?: ReadonlyMap<string, string>;
  transaction?: Pick<StorageOps, "queryDocuments">;
}) {
  const variantIds = [...new Set(input.variantIds)];
  const reserved = new Map<string, number>();
  if (variantIds.length === 0) {
    return reserved;
  }

  const storage = input.transaction ?? (await getStorage());
  const now = Date.now();
  const sharedIds = [...new Set(input.stockProductIds?.values() ?? [])];
  const page = await storage.queryDocuments({
    collections: [collection],
    where: [
      { field: "expiresAt", op: "gt", value: now },
      {
        or: [
          { field: "variantIds", op: "in", value: variantIds },
          ...(sharedIds.length
            ? [{ field: "stockProductIds", op: "in" as const, value: sharedIds }]
            : []),
        ],
      },
    ],
  });
  for (const row of page.items) {
    if (row.deletedAt) {
      continue;
    }
    const reservation = readReservation(row.doc);
    if (
      reservation.cartKey === input.cartKey ||
      reservation.expiresAt <= now ||
      reservation.reservationState !== "held"
    ) {
      continue;
    }
    for (const item of readStockReservations(reservation)) {
      for (const variantId of variantIds) {
        const productId = input.stockProductIds?.get(variantId);
        if (
          item.stockProductId
            ? productId !== item.stockProductId
            : productId !== undefined || item.variantId !== variantId
        ) {
          continue;
        }
        reserved.set(variantId, (reserved.get(variantId) ?? 0) + item.reservedQuantity);
      }
    }
  }
  return reserved;
}

export function addBackorderedQuantities<T extends { variantId: string }>(
  items: ReadonlyArray<T>,
  quantities: ReadonlyMap<string, number>,
) {
  return items.map((item) => {
    const backorderedQuantity = quantities.get(item.variantId) ?? 0;
    return backorderedQuantity > 0 ? { ...item, backorderedQuantity } : { ...item };
  });
}

function confirmation(
  id: string,
  {
    expiresAt,
    quote,
    orderId,
  }: {
    expiresAt: number;
    quote: Pick<CheckoutQuote, "version" | "currency" | "subtotal"> & {
      items: ReadonlyArray<{ variantId: string; shopperHidden?: true }>;
    } & Partial<Pick<CheckoutQuote, "adjustments" | "payableAmount">>;
    orderId?: string;
  },
): ConfirmedCheckout {
  const base = {
    id,
    quoteVersion: quote.version,
    currency: quote.currency,
    subtotal: quote.subtotal,
  };
  const completed = orderId
    ? { ...base, status: "completed" as const, orderId }
    : { ...base, status: "reserved" as const, expiresAt: new Date(expiresAt).toISOString() };
  if (quote.adjustments && quote.payableAmount !== undefined) {
    return {
      ...completed,
      adjustments: shopperQuote(quote).adjustments!,
      payableAmount: quote.payableAmount,
    };
  }
  return completed;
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

type PosCashConfirmation = {
  locationId: string;
  cashierId: string;
  receivedAmount: number;
  requestFingerprint: string;
  loadCart: () => Promise<Awaited<ReturnType<typeof readOwnedCart>>>;
};

export const posCashReceiptSchema = z.strictObject({
  locationId: z.string().min(1).max(200),
  cashierId: z.string().min(1).max(200),
  receivedAmount: z.int().nonnegative().safe(),
  changeAmount: z.int().nonnegative().safe(),
  currency: z.string().length(3),
  requestFingerprint: z.hash("sha256"),
});

export async function confirmCheckout(
  name: string,
  owner: string,
  quoteVersion: string,
  requestId: string,
  pricing: CheckoutPricing,
  shopperKind?: "guest" | "account",
  customerEmail?: string,
  customerNote?: string,
  posCash?: PosCashConfirmation,
  shippingStreet?: z.output<typeof checkoutShippingStreetSchema>,
): Promise<ConfirmedCheckout> {
  const storage = await getCheckoutStorage();
  const cartKey = cartId(name, owner);
  const id = `checkout-${createHash("sha256")
    .update(JSON.stringify([cartKey, requestId.toLowerCase()]))
    .digest("hex")}`;
  return storage.transaction(async (tx) => {
    if (Boolean(posCash) !== Boolean(pricing.pointOfSale)) {
      throw new CmsError("POS confirmation requires an authorized cash receipt.", "FORBIDDEN");
    }
    if (!posCash) {
      await assertGuestCheckoutAllowed(shopperKind, tx);
    }
    const cartRecord = posCash ? null : await tx.getDocument(cartCollection.name, cartKey);
    const previous = await tx.getDocument(collection, id);
    if (previous) {
      const reservation = readReservation(previous.doc);
      if (customerNote !== undefined && reservation.customerNote !== (customerNote || undefined)) {
        throw new CmsError("Use a new request ID to change the checkout note.", "CONFLICT", {
          reason: "REQUEST_ID_REUSED",
        });
      }
      if (shippingStreet) {
        const saved = checkoutShippingStreetSchema.safeParse(previous.doc.shippingStreet);
        if (
          !saved.success ||
          saved.data.line1 !== shippingStreet.line1 ||
          saved.data.line2 !== shippingStreet.line2
        ) {
          throw new CmsError("Use a new request ID to change the delivery address.", "CONFLICT", {
            reason: "REQUEST_ID_REUSED",
          });
        }
      }
      if (reservation.quote.version !== quoteVersion) {
        throw new CmsError("Use a new request ID to confirm a different quote.", "CONFLICT", {
          reason: "REQUEST_ID_REUSED",
        });
      }
      if (previous.deletedAt) {
        throw new CmsError(
          "The reservation expired. Review a new quote to try again.",
          "CONFLICT",
          { reason: "RESERVATION_EXPIRED" },
        );
      }
      if (posCash) {
        const receipt = posCashReceiptSchema.safeParse(previous.doc.posCash);
        const order = await tx.getDocument(orderCollection.name, id);
        if (
          previous.deletedAt ||
          !receipt.success ||
          receipt.data.locationId !== posCash.locationId ||
          receipt.data.cashierId !== posCash.cashierId ||
          receipt.data.receivedAmount !== posCash.receivedAmount ||
          receipt.data.requestFingerprint !== posCash.requestFingerprint ||
          reservation.reservationState !== "consumed" ||
          !order ||
          order.deletedAt ||
          order.doc.salesChannel !== "pos" ||
          order.doc.checkoutAttemptId !== id ||
          !["paid", "no_payment_required", "partially_refunded", "refunded"].includes(
            String(order.doc.paymentStatus),
          )
        ) {
          throw new CmsError(
            "This POS request ID was already used or its receipt is unavailable.",
            "CONFLICT",
          );
        }
        return confirmation(id, { ...reservation, orderId: order.id });
      }
      if (
        reservation.paymentStatus === "no_payment_required" &&
        reservation.reservationState === "consumed"
      ) {
        const order = await tx.getDocument(orderCollection.name, id);
        if (
          order &&
          !order.deletedAt &&
          order.doc.checkoutAttemptId === id &&
          order.doc.amount === 0 &&
          order.doc.paymentStatus === "no_payment_required"
        ) {
          return confirmation(id, { ...reservation, orderId: order.id });
        }
        throw new CmsError("The completed no-payment order could not be read.", "INTERNAL");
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
      await requireReservedSellingCountry(previous.doc, tx);
      return confirmation(id, reservation);
    }

    const cart = posCash ? await posCash.loadCart() : await readOwnedCart(name, owner);

    // The adapter locks each set in document ID order. Read the public catalog
    // again through the CMS while those locks are held.
    const variantIds = cart.items.map(({ variantId }) => variantId);
    const variants = await tx.getDocuments(productVariantCollection.name, variantIds);
    const productIds = variants.flatMap(({ doc }) =>
      typeof doc.product === "string" ? [doc.product] : [],
    );
    const products = await tx.getDocuments(productCollection.name, productIds);
    const extensions = [...(pricing.validationExtensions ?? [])].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    for (const extension of extensions) {
      await extension.lockForCheckout?.(tx);
    }
    for (const extension of [...(pricing.itemPricingExtensions ?? [])].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      await extension.lockForCheckout?.(tx);
    }
    await pricing.marketplace?.lockForCheckout(tx);
    await lockCheckoutCoupons(cart.couponCodes, tx);
    const {
      quote,
      inventory,
      stockProductIds,
      backorders,
      marketplaceAllocation,
      downloadSnapshot,
      stripeTaxCalculation,
      couponShopperKey,
    } = await priceCheckoutCart(name, owner, cart, { ...pricing, transaction: tx });
    const orderCostSnapshot = marketplaceAllocation
      ? undefined
      : buildOrderCostSnapshot({
          currency: quote.currency,
          items: quote.items,
          variants,
          products,
        });
    if (quote.version !== quoteVersion) {
      throw new CmsError("Your cart or its prices changed. Review the current quote.", "CONFLICT", {
        reason: "QUOTE_CHANGED",
      });
    }

    if (pricing.stripeTax && quote.payableAmount > 0 && !stripeTaxCalculation) {
      throw new CmsError(
        "Enter a destination for Stripe Tax before confirming checkout.",
        "CONFLICT",
        {
          reason: "STRIPE_TAX_DESTINATION_REQUIRED",
        },
      );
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
            ...(stockProductIds.size
              ? [
                  {
                    field: "stockProductIds",
                    op: "in" as const,
                    value: [...new Set(stockProductIds.values())],
                  },
                ]
              : []),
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
      for (const held of readStockReservations(reservation)) {
        for (const variantId of inventory.keys()) {
          const productId = stockProductIds.get(variantId);
          if (
            held.stockProductId
              ? productId !== held.stockProductId
              : productId !== undefined || held.variantId !== variantId
          ) {
            continue;
          }
          const available = inventory.get(variantId);
          if (available !== undefined && available !== null) {
            inventory.set(variantId, Math.max(0, available - held.reservedQuantity));
          }
        }
      }
    }
    const requestedQuantities = new Map<string, number>();
    for (const { variantId, quantity } of quote.items) {
      requestedQuantities.set(variantId, (requestedQuantities.get(variantId) ?? 0) + quantity);
    }
    const stockRequests = [...requestedQuantities].map(([variantId, quantity]) => {
      const available = inventory.get(variantId);
      if (available === undefined) {
        throw new CmsError("Stock could not be read.", "INTERNAL");
      }
      return {
        variantId,
        stockKey: stockProductIds.has(variantId)
          ? `product:${stockProductIds.get(variantId)}`
          : `variant:${variantId}`,
        quantity,
        available,
        backorders: backorders.get(variantId) ?? "no",
      };
    });
    const allocations = allocateStockPools(stockRequests);
    if (!allocations) {
      throw new CmsError("Some items are already reserved. Review your cart.", "CONFLICT", {
        reason: "STOCK_UNAVAILABLE",
      });
    }
    const stockReservations = allocations.map((allocation) => ({
      ...allocation,
      ...(stockProductIds.has(allocation.variantId)
        ? { stockProductId: stockProductIds.get(allocation.variantId) }
        : null),
    }));

    const { holdStockMinutes } = await loadStoreStockHoldSettings(tx);
    const expiresAt = now + holdStockMinutes * minute;
    if (!canRepresentStockHoldExpiry(holdStockMinutes, now)) {
      throw new CmsError(
        "The configured stock hold duration is outside the supported range.",
        "CONFLICT",
        {
          reason: "STOCK_HOLD_DURATION_INVALID",
        },
      );
    }
    const appliedCoupons = quote.coupons ?? (quote.coupon ? [quote.coupon] : []);
    const appliedCouponCodes = appliedCoupons.map(({ code }) => code);
    if (quote.payableAmount === 0 && marketplaceAllocation) {
      throw new CmsError(
        "Zero-total marketplace checkout is not supported yet. Use a positive-total order or a non-marketplace checkout.",
        "CONFLICT",
        { reason: "MARKETPLACE_ZERO_TOTAL_UNSUPPORTED" },
      );
    }
    if (marketplaceAllocation && stockReservations.some((item) => item.backorderedQuantity > 0)) {
      throw new CmsError(
        "Marketplace checkout does not support backordered items yet. Remove them or use a single-store checkout.",
        "CONFLICT",
        { reason: "MARKETPLACE_BACKORDERS_UNSUPPORTED" },
      );
    }

    const noPaymentRequired = quote.payableAmount === 0;
    if (
      posCash &&
      (posCash.receivedAmount < quote.payableAmount ||
        (noPaymentRequired && posCash.receivedAmount !== 0) ||
        stockReservations.some((item) => item.backorderedQuantity > 0))
    ) {
      throw new CmsError("POS cash or stock is insufficient for this sale.", "CONFLICT", {
        reason: "POS_CASH_OR_STOCK_UNAVAILABLE",
      });
    }
    const posReceipt = posCash
      ? posCashReceiptSchema.parse({
          locationId: posCash.locationId,
          cashierId: posCash.cashierId,
          receivedAmount: posCash.receivedAmount,
          changeAmount: posCash.receivedAmount - quote.payableAmount,
          currency: quote.currency,
          requestFingerprint: posCash.requestFingerprint,
        })
      : undefined;
    const completeImmediately = noPaymentRequired || Boolean(posCash);
    const shippingDestination = quote.acceptsShippingStreet ? cart.checkoutDestination : undefined;
    if (shippingStreet && !shippingDestination) {
      throw new CmsError(
        "Set a shipping destination before entering a delivery address.",
        "CONFLICT",
      );
    }
    const attempt = {
      storeId: name,
      cartKey,
      cartRevision: cart.revision,
      ...(shippingDestination ? { shippingDestination } : null),
      ...(shippingStreet ? { shippingStreet } : null),
      ...(cart.billingDestination ? { billingCountry: cart.billingDestination.country } : null),
      placedAt: new Date(now).toISOString(),
      ...(customerEmail ? { customerEmail } : null),
      ...(customerNote ? { customerNote } : null),
      expiresAt,
      variantIds,
      ...(stockProductIds.size
        ? { stockProductIds: [...new Set(stockProductIds.values())] }
        : null),
      quote,
      ...(stripeTaxCalculation ? { stripeTaxCalculation } : null),
      stockReservations,
      ...(orderCostSnapshot ? { orderCostSnapshot } : null),
      ...(downloadSnapshot.length > 0 ? { downloadSnapshot } : null),
      ...(completeImmediately
        ? {
            paymentStatus: noPaymentRequired ? "no_payment_required" : "paid",
            reservationState: "consumed",
          }
        : null),
      ...(posReceipt ? { posCash: posReceipt } : null),
      ...(appliedCouponCodes.length > 0
        ? {
            couponCode: appliedCouponCodes[0],
            couponCodes: appliedCouponCodes,
            couponUserKey: couponShopperKey ?? cartKey,
          }
        : null),
    };
    if (completeImmediately) {
      const inventoryChanges = new Map<
        string,
        {
          row: (typeof variants)[number];
          collection: string;
          field: "inventory" | "sharedStockQuantity";
          quantity: number;
        }
      >();
      const reducedVariants: Array<string> = [];
      for (const reservation of stockReservations) {
        const { variantId, stockProductId, reservedQuantity: quantity } = reservation;
        if (quantity === 0 || inventory.get(variantId) === null) {
          continue;
        }
        const row = stockProductId
          ? products.find((product) => product.id === stockProductId)
          : variants.find((variant) => variant.id === variantId);
        const field = stockProductId ? "sharedStockQuantity" : "inventory";
        const collection = stockProductId ? productCollection.name : productVariantCollection.name;
        const key = collection + ":" + (row?.id ?? "");
        const previous = inventoryChanges.get(key);
        const total = (previous?.quantity ?? 0) + quantity;
        const stock = z.int().nonnegative().safeParse(row?.doc[field]);
        const revision = z.int().positive().safeParse(row?.doc._revision);
        if (
          !row ||
          (!stockProductId &&
            row.doc.trackInventory !== true &&
            row.doc.trackInventory !== undefined) ||
          !stock.success ||
          !revision.success ||
          stock.data < total
        ) {
          throw new CmsError("Some items are already reserved. Review your cart.", "CONFLICT", {
            reason: "STOCK_UNAVAILABLE",
          });
        }
        inventoryChanges.set(key, {
          row,
          collection,
          field,
          quantity: total,
        });
        reducedVariants.push(variantId);
      }
      for (const change of inventoryChanges.values()) {
        await commitDocument(
          change.collection,
          change.row.id,
          {
            ...change.row.doc,
            [change.field]: Number(change.row.doc[change.field]) - change.quantity,
          },
          {
            actor: "tancommerce-checkout",
            expectedRevision: z.int().positive().parse(change.row.doc._revision),
            expectedPendingVersion: 0,
            ctx: context,
          },
        );
      }
      if (!posCash) {
        const cartRevision = z.int().positive().safeParse(cartRecord?.doc._revision);
        if (!cartRecord || cartRecord.deletedAt || !cartRevision.success) {
          throw new CmsError("The cart could not be completed safely.", "CONFLICT");
        }
        await commitDocument(
          cartCollection.name,
          cartKey,
          { items: [], published: false },
          {
            actor: "tancommerce-checkout",
            expectedRevision: cartRevision.data,
            expectedPendingVersion: 0,
            ctx: context,
          },
        );
      }
      await commitDocument(
        orderCollection.name,
        id,
        {
          checkoutAttemptId: id,
          placedAt: attempt.placedAt,
          ...(noPaymentRequired ? null : { paidAt: attempt.placedAt }),
          orderNumber: id,
          amount: quote.payableAmount,
          currency: quote.currency,
          items: attachOrderCostSnapshot(
            addBackorderedQuantities(
              quote.items,
              new Map(stockReservations.map((item) => [item.variantId, item.backorderedQuantity])),
            ),
            orderCostSnapshot,
            quote.currency,
          ),
          ...(downloadSnapshot.length > 0 ? { downloadSnapshot } : null),
          pricingSnapshot: {
            currency: quote.currency,
            subtotal: quote.subtotal,
            adjustments: quote.adjustments,
            payableAmount: quote.payableAmount,
            ...(quote.coupon ? { coupon: quote.coupon } : null),
            ...(quote.coupons ? { coupons: quote.coupons } : null),
          },
          status: "processing",
          paymentStatus: noPaymentRequired ? "no_payment_required" : "paid",
          ...(posReceipt && posCash
            ? {
                salesChannel: "pos",
                posStoreId: name,
                posLocationId: posCash.locationId,
                posCash: posReceipt,
              }
            : null),
          fulfillmentStatus: "ready",
          ...(shopperKind ? { shopperKind } : null),
          ...(customerEmail ? { customerEmail } : null),
          ...(customerNote ? { customerNote } : null),
          published: false,
        },
        {
          actor: "tancommerce-checkout",
          expectedRevision: 0,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      await issueDownloadGrants(tx, id, downloadSnapshot, now);
      Object.assign(attempt, {
        completedEffects: [
          noPaymentRequired ? "no_payment_required" : "pos_cash",
          "order",
          "reservation",
          ...reducedVariants.map((variantId) => `inventory:${variantId}`),
        ],
      });
    }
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
    return confirmation(id, {
      ...attempt,
      ...(completeImmediately ? { orderId: id } : null),
    });
  });
}

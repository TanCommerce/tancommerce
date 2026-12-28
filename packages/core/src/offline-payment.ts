import { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import {
  addBackorderedQuantities,
  getCheckoutStorage,
  readReservation,
  readStockReservations,
} from "./checkout-store.ts";
import {
  offlinePaymentReceiptCollection,
  offlinePaymentSettingsCollection,
} from "./collections/index.ts";
import {
  cartCollection,
  catalogCurrencies,
  checkoutAttemptCollection,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { cartId } from "./cart-store.ts";
import { allocateStock } from "./checkout-settlement.ts";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { requireReservedSellingCountry } from "./store-selling-countries.ts";
import { loadCheckoutShippingMethodsForZone } from "./shipping-methods.ts";
import { loadShippingZones, resolveShippingZone } from "./shipping-zones.ts";
import { attachOrderCostSnapshot } from "./cogs.ts";
import type { OfflinePaymentMethod } from "./types.ts";

const methods = [
  "bank_transfer",
  "cheque",
  "cod",
] as const satisfies ReadonlyArray<OfflinePaymentMethod>;

const bankAccountSchema = z.strictObject({
  accountName: z.string().trim().min(1).max(200),
  accountNumber: z.string().trim().min(1).max(100),
  bankName: z.string().trim().min(1).max(200),
  sortCode: z.string().trim().max(100).optional(),
  iban: z.string().trim().max(100).optional(),
  bic: z.string().trim().max(100).optional(),
});

export const offlineOrderSnapshotSchema = z
  .strictObject({
    method: z.enum(methods),
    title: z.string().trim().min(1).max(100),
    description: z.string().max(500),
    instructions: z.string().max(5000),
    bankAccounts: z.array(bankAccountSchema).max(20).optional(),
    settingsRevision: z.int().nonnegative().safe(),
    dueAmount: z.int().positive().safe(),
    currency: z.enum(catalogCurrencies),
  })
  .superRefine((snapshot, context) => {
    if (snapshot.method === "bank_transfer" && !snapshot.bankAccounts?.length) {
      context.addIssue({
        code: "custom",
        path: ["bankAccounts"],
        message: "Bank accounts are required.",
      });
    }
    if (snapshot.method !== "bank_transfer" && snapshot.bankAccounts !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["bankAccounts"],
        message: "Bank accounts are not valid for this method.",
      });
    }
  });

const baseSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(100),
  description: z.string().max(500),
  instructions: z.string().max(5000),
  allowedShippingMethodIds: z.array(z.string().trim().min(1).max(200)).max(100),
  expectedRevision: z.int().nonnegative(),
});

export const offlineSettingsInputSchema = z
  .discriminatedUnion("method", [
    z.strictObject({
      method: z.literal("bank_transfer"),
      settings: baseSettingsSchema.extend({ bankAccounts: z.array(bankAccountSchema).max(20) }),
    }),
    z.strictObject({ method: z.literal("cheque"), settings: baseSettingsSchema }),
    z.strictObject({
      method: z.literal("cod"),
      settings: baseSettingsSchema.extend({ allowVirtualOrders: z.boolean() }),
    }),
  ])
  .superRefine((input, context) => {
    if (
      input.method === "bank_transfer" &&
      input.settings.enabled &&
      input.settings.bankAccounts.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["settings", "bankAccounts"],
        message: "Add at least one bank account before enabling bank transfer.",
      });
    }
  });

export type OfflineSettingsInput = z.infer<typeof offlineSettingsInputSchema>;

function providerAlreadyStarted(doc: IndexedDocumentRecord["doc"]) {
  return [
    "providerIdentity",
    "providerAttempt",
    "providerReferenceKey",
    "providerSessionKey",
    "stripeAccountId",
    "stripeSessionId",
    "stripeIdempotencyKey",
  ].some((field) => {
    const value = doc[field];
    if (value === undefined || value === null || value === "") {
      return false;
    }
    if (typeof value === "object" && !Array.isArray(value)) {
      return Object.keys(value).length > 0;
    }
    return true;
  });
}

export async function listOfflinePaymentMethods(
  storeKey: string,
  owner: string,
  checkoutId: string,
  transaction?: StorageOps,
) {
  const list = async (tx: StorageOps) => {
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, checkoutId);
    if (!attempt || attempt.deletedAt || attempt.doc.cartKey !== cartId(storeKey, owner)) {
      throw new CmsError("Checkout not found.", "NOT_FOUND");
    }
    if (readCheckoutStripeTax(attempt.doc.stripeTaxCalculation)) {
      return [];
    }
    const reservation = readReservation(attempt.doc);
    if (
      reservation.expiresAt <= Date.now() ||
      reservation.reservationState !== "held" ||
      reservation.paymentStatus !== "pending" ||
      reservation.quote.payableAmount === undefined ||
      reservation.quote.payableAmount <= 0 ||
      hasMarketplaceState(attempt.doc) ||
      providerAlreadyStarted(attempt.doc) ||
      (await tx.getDocument(orderCollection.name, checkoutId))
    ) {
      return [];
    }

    const cart = await tx.getDocument(cartCollection.name, attempt.doc.cartKey);
    const selectedShippingMethodId = reservation.quote.adjustments?.shippingMethodId;
    if (!cart || cart.deletedAt || cart.doc.shippingMethodId !== (selectedShippingMethodId ?? "")) {
      return [];
    }

    let selectedShippingType: "flat" | "free" | "pickup" | "weight" | null = null;
    if (selectedShippingMethodId) {
      const destination = checkoutDestinationSchema.safeParse(cart?.doc.checkoutDestination);
      if (!destination.success || !cart || cart.deletedAt) {
        return [];
      }
      const zones = await loadShippingZones(tx);
      const zone = resolveShippingZone({ zones, destination: destination.data });
      if (!zone) {
        return [];
      }
      const shippingMethods = await loadCheckoutShippingMethodsForZone(zone.id, tx);
      const selected = shippingMethods.find(({ id }) => id === selectedShippingMethodId);
      if (!selected || selected.zoneId !== zone.id) {
        return [];
      }
      selectedShippingType = selected.type;
    }

    const itemRows = await tx.getDocuments(
      productVariantCollection.name,
      reservation.quote.items.map(({ variantId }) => variantId),
    );
    if (
      itemRows.length !== reservation.quote.items.length ||
      itemRows.some(({ deletedAt }) => deletedAt)
    ) {
      return [];
    }
    const productIds = itemRows.flatMap(({ doc }) =>
      typeof doc.product === "string" ? [doc.product] : [],
    );
    const products = await tx.getDocuments(productCollection.name, [...new Set(productIds)]);
    if (
      products.length !== new Set(productIds).size ||
      products.some(({ deletedAt }) => deletedAt)
    ) {
      return [];
    }
    const productById = new Map(products.map((row) => [row.id, row.doc]));
    const allVirtual = itemRows.every(({ doc }) => {
      const product = typeof doc.product === "string" ? productById.get(doc.product) : undefined;
      return product?.productType === "digital";
    });
    const cartHasShipping = itemRows.some(({ doc }) => {
      const product = typeof doc.product === "string" ? productById.get(doc.product) : undefined;
      return product !== undefined && product.productType !== "digital";
    });
    const summaries = [];
    for (const method of methods) {
      const { settings } = await readOfflinePaymentSettings(storeKey, method, tx);
      if (settings.enabled !== true) {
        continue;
      }
      const allowedShippingMethodIds = z
        .array(z.string())
        .safeParse(settings.allowedShippingMethodIds);
      if (!allowedShippingMethodIds.success) {
        continue;
      }
      const allowedVirtualCod =
        method === "cod" && allVirtual && settings.allowVirtualOrders === true;
      if (
        allowedShippingMethodIds.data.length > 0 &&
        !allowedVirtualCod &&
        (!selectedShippingMethodId ||
          !allowedShippingMethodIds.data.includes(selectedShippingMethodId))
      ) {
        continue;
      }
      if (method === "cod") {
        if (allVirtual && settings.allowVirtualOrders !== true) {
          continue;
        }
        if (
          !allVirtual &&
          (!cartHasShipping ||
            !selectedShippingMethodId ||
            !selectedShippingType ||
            selectedShippingType === "pickup")
        ) {
          continue;
        }
      }
      if (typeof settings.title !== "string" || typeof settings.description !== "string") {
        continue;
      }
      summaries.push({ method, title: settings.title, description: settings.description });
    }
    return summaries;
  };
  if (transaction) {
    return list(transaction);
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(list);
}

const checkoutRevision = z.int().positive().safe();

function quoteItemsForOrder(value: unknown) {
  return z
    .array(z.object({ variantId: z.string(), quantity: z.int().positive().safe() }).passthrough())
    .nonempty()
    .parse(value);
}

function cartQuantities(
  items: Array<{ variantId: string; quantity: number; attributeTermIds?: Array<string> }>,
) {
  const result = new Map<string, number>();
  for (const item of items) {
    const key = JSON.stringify([item.variantId, [...(item.attributeTermIds ?? [])].sort()]);
    result.set(key, (result.get(key) ?? 0) + item.quantity);
  }
  return result;
}

function sameReservedCartItems(
  cartItems: unknown,
  reservedItems: Array<{ variantId: string; quantity: number; attributeTermIds?: Array<string> }>,
) {
  const cart = z
    .array(
      z.object({
        variantId: z.string(),
        quantity: z.int().positive(),
        attributeTermIds: variationTermIdsSchema.optional(),
      }),
    )
    .safeParse(cartItems);
  if (!cart.success) {
    return false;
  }
  const current = cartQuantities(cart.data);
  const reserved = cartQuantities(reservedItems);
  return (
    current.size === reserved.size &&
    [...current].every(([variantId, quantity]) => reserved.get(variantId) === quantity)
  );
}

function offlineOrderResult(
  order: {
    id: string;
    doc: {
      checkoutAttemptId?: unknown;
      offlineStoreKey?: unknown;
      offlinePayment?: unknown;
      paymentStatus?: unknown;
    };
  },
  checkoutId: string,
  requestedMethod: OfflinePaymentMethod,
  storeKey: string,
) {
  const snapshot = z
    .object({
      method: z.enum(methods),
      dueAmount: z.int().positive().safe(),
      currency: z.string(),
    })
    .safeParse(order.doc.offlinePayment);
  if (
    order.doc.checkoutAttemptId !== checkoutId ||
    order.doc.offlineStoreKey !== storeKey ||
    !snapshot.success ||
    snapshot.data.method !== requestedMethod ||
    !["unpaid", "paid", "refunded", "partially_refunded"].includes(String(order.doc.paymentStatus))
  ) {
    throw new CmsError("An order already exists for this checkout.", "CONFLICT");
  }
  return {
    orderId: order.id,
    checkoutId,
    method: snapshot.data.method,
    status: order.doc.paymentStatus,
    amount: snapshot.data.dueAmount,
    currency: snapshot.data.currency,
  };
}

export async function createOfflineOrder(
  storeKey: string,
  owner: string,
  checkoutId: string,
  method: OfflinePaymentMethod,
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const [attempt] = await tx.getDocuments(checkoutAttemptCollection.name, [checkoutId]);
    if (!attempt || attempt.deletedAt || attempt.doc.cartKey !== cartId(storeKey, owner)) {
      throw new CmsError("Checkout not found.", "NOT_FOUND");
    }

    const existingOrder = await tx.getDocument(orderCollection.name, checkoutId);
    if (existingOrder && !existingOrder.deletedAt) {
      return offlineOrderResult(existingOrder, checkoutId, method, storeKey);
    }

    if (readCheckoutStripeTax(attempt.doc.stripeTaxCalculation)) {
      throw new CmsError("This checkout tax calculation requires Stripe payment.", "CONFLICT");
    }
    const reservation = readReservation(attempt.doc);
    if (
      reservation.expiresAt <= Date.now() ||
      reservation.reservationState !== "held" ||
      reservation.paymentStatus !== "pending" ||
      reservation.quote.payableAmount === undefined ||
      reservation.quote.payableAmount <= 0
    ) {
      throw new CmsError("This checkout is not eligible for offline payment.", "CONFLICT");
    }
    if (hasMarketplaceState(attempt.doc)) {
      throw new CmsError("Offline payment is not supported for marketplace checkout.", "CONFLICT", {
        reason: "OFFLINE_MARKETPLACE_UNSUPPORTED",
      });
    }

    await requireReservedSellingCountry(attempt.doc, tx);

    const eligibleMethods = await listOfflinePaymentMethods(storeKey, owner, checkoutId, tx);
    if (!eligibleMethods.some((candidate) => candidate.method === method)) {
      throw new CmsError("The selected offline payment method is unavailable.", "CONFLICT");
    }
    const settings = await readOfflinePaymentSettings(storeKey, method, tx);
    const title = z.string().trim().min(1).max(100).parse(settings.settings.title);
    const description = z.string().max(500).parse(settings.settings.description);
    const instructions = z.string().max(5000).parse(settings.settings.instructions);
    const revision = z.int().nonnegative().safe().parse(settings.settings.revision);
    const bankAccounts =
      method === "bank_transfer"
        ? z.array(bankAccountSchema).parse(settings.settings.bankAccounts)
        : undefined;
    const amount = z.int().positive().safe().parse(reservation.quote.payableAmount);
    const currency = z.string().min(3).max(3).parse(reservation.quote.currency);
    const inventory = await allocateStock(
      tx,
      checkoutId,
      reservation.quote.items,
      readStockReservations(reservation),
    );
    if (!inventory) {
      throw new CmsError("Some items are no longer available.", "CONFLICT", {
        reason: "STOCK_UNAVAILABLE",
      });
    }
    const cart = await tx.getDocument(cartCollection.name, attempt.doc.cartKey);
    const snapshot = {
      method,
      title,
      description,
      instructions,
      ...(bankAccounts ? { bankAccounts } : null),
      settingsRevision: revision,
      dueAmount: amount,
      currency,
    };
    const rawQuote = z
      .object({
        items: z.array(z.json()).nonempty(),
        subtotal: z.int().nonnegative().safe(),
        coupon: z.json().optional(),
        coupons: z.array(z.json()).optional(),
      })
      .parse(attempt.doc.quote);
    const orderStatus = method === "cod" ? "processing" : "on-hold";
    const customerEmail = z.email().max(254).safeParse(attempt.doc.customerEmail).data;
    const order = {
      checkoutAttemptId: checkoutId,
      placedAt: reservation.placedAt ?? new Date().toISOString(),
      orderNumber: checkoutId,
      offlineStoreKey: storeKey,
      amount,
      currency,
      items: attachOrderCostSnapshot(
        addBackorderedQuantities(
          quoteItemsForOrder(rawQuote.items),
          inventory.backorderedQuantities,
        ),
        reservation.orderCostSnapshot,
        currency,
      ),
      pricingSnapshot: {
        currency,
        subtotal: rawQuote.subtotal,
        ...(reservation.quote.adjustments ? { adjustments: reservation.quote.adjustments } : null),
        payableAmount: amount,
        ...(rawQuote.coupon ? { coupon: rawQuote.coupon } : null),
        ...(rawQuote.coupons ? { coupons: rawQuote.coupons } : null),
      },
      offlinePayment: offlineOrderSnapshotSchema.parse(snapshot),
      status: orderStatus,
      paymentStatus: "unpaid",
      fulfillmentStatus: "ready",
      ...(reservation.shopperKind ? { shopperKind: reservation.shopperKind } : null),
      ...(customerEmail ? { customerEmail } : null),
      ...(reservation.customerNote ? { customerNote: reservation.customerNote } : null),
      published: false,
    };
    const writeContext = systemContext("create order for an eligible offline checkout");
    await commitDocument(orderCollection.name, checkoutId, order, {
      actor: "tancommerce-offline-checkout",
      expectedRevision: 0,
      expectedPendingVersion: 0,
      ctx: writeContext,
    });
    await commitDocument(
      checkoutAttemptCollection.name,
      checkoutId,
      {
        ...attempt.doc,
        reservationState: "consumed",
        paymentStatus: "pending",
        completedEffects: [
          "offline_order",
          "order",
          "reservation",
          ...inventory.allocatedVariants.map((variantId) => `inventory:${variantId}`),
        ],
        published: false,
      },
      {
        actor: "tancommerce-offline-checkout",
        expectedRevision: checkoutRevision.parse(attempt.doc._revision),
        expectedPendingVersion: 0,
        ctx: writeContext,
      },
    );
    if (
      cart &&
      !cart.deletedAt &&
      sameReservedCartItems(cart.doc.items, reservation.quote.items) &&
      checkoutRevision.safeParse(cart.doc._revision).success
    ) {
      await commitDocument(
        cartCollection.name,
        attempt.doc.cartKey,
        { items: [], published: false },
        {
          actor: "tancommerce-offline-checkout",
          expectedRevision: checkoutRevision.parse(cart.doc._revision),
          expectedPendingVersion: 0,
          ctx: writeContext,
        },
      );
    }
    return offlineOrderResult({ id: checkoutId, doc: order }, checkoutId, method, storeKey);
  });
}

function settingsId(storeKey: string, method: OfflinePaymentMethod) {
  const digest = createHash("sha256")
    .update(JSON.stringify([storeKey, method]))
    .digest("hex");
  return `offline-settings-${digest}`;
}

function defaultSettings(method: OfflinePaymentMethod) {
  const title =
    method === "bank_transfer"
      ? "Direct bank transfer"
      : method === "cheque"
        ? "Cheque"
        : "Cash on delivery";
  return {
    enabled: false,
    title,
    description: "",
    instructions: "",
    ...(method === "bank_transfer" ? { bankAccounts: [] } : null),
    allowedShippingMethodIds: [],
    ...(method === "cod" ? { allowVirtualOrders: false } : null),
    revision: 0,
  };
}

export async function readOfflinePaymentSettings(
  storeKey: string,
  method: OfflinePaymentMethod,
  transaction?: StorageOps,
) {
  const storage = transaction ?? (await getCheckoutStorage());
  const row = await storage.getDocument(
    offlinePaymentSettingsCollection.name,
    settingsId(storeKey, method),
  );
  if (!row || row.deletedAt) {
    return { method, settings: defaultSettings(method) };
  }
  const doc = row.doc;
  if (doc.storeKey !== storeKey || doc.method !== method || !Number.isSafeInteger(doc.revision)) {
    throw new CmsError("Offline payment settings could not be read safely.", "INTERNAL");
  }
  const {
    storeKey: _storeKey,
    method: _method,
    _revision: _cmsRevision,
    _updatedAt,
    published: _published,
    ...settings
  } = doc;
  return { method, settings };
}

export async function saveOfflinePaymentSettings(storeKey: string, input: OfflineSettingsInput) {
  const parsed = offlineSettingsInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new CmsError("Offline payment settings are invalid.", "BAD_REQUEST");
  }
  const { method, settings } = parsed.data;
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    await tx.lockCollection?.(offlinePaymentSettingsCollection.name);
    const id = settingsId(storeKey, method);
    const row = await tx.getDocument(offlinePaymentSettingsCollection.name, id);
    const cmsRevision = z.int().nonnegative().safeParse(row?.doc._revision);
    if (row && !cmsRevision.success) {
      throw new CmsError("Offline payment settings could not be revised safely.", "INTERNAL");
    }
    const currentRevision = row?.doc.revision;
    const current = Number.isSafeInteger(currentRevision) ? currentRevision : 0;
    if (current !== settings.expectedRevision) {
      throw new CmsError("Offline payment settings changed. Reload and try again.", "CONFLICT");
    }
    const { expectedRevision: _expectedRevision, ...values } = settings;
    const saved = {
      storeKey,
      method,
      ...values,
      revision: current + 1,
      published: false,
    };
    try {
      await commitDocument(offlinePaymentSettingsCollection.name, id, saved, {
        actor: "tancommerce-offline-settings",
        expectedRevision: cmsRevision.success ? cmsRevision.data : 0,
        expectedPendingVersion: 0,
        ctx: systemContext("save authorized offline payment settings"),
      });
    } catch {
      throw new CmsError("Offline payment settings could not be saved safely.", "CONFLICT");
    }
    return readOfflinePaymentSettings(storeKey, method, tx);
  });
}

async function readOfflineOrder(storeKey: string, orderId: string, owner?: string, staff = false) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const order = await tx.getDocument(orderCollection.name, orderId);
    if (!order || order.deletedAt) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const snapshot = offlineOrderSnapshotSchema.safeParse(order.doc.offlinePayment);
    if (
      !snapshot.success ||
      order.doc.offlineStoreKey !== storeKey ||
      order.doc.checkoutAttemptId !== orderId ||
      order.doc.amount !== snapshot.data.dueAmount ||
      order.doc.currency !== snapshot.data.currency
    ) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, orderId);
    if (
      !attempt ||
      attempt.deletedAt ||
      (owner !== undefined && attempt.doc.cartKey !== cartId(storeKey, owner))
    ) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const receiptRecord = await tx.getDocument(offlinePaymentReceiptCollection.name, orderId);
    let receipt: {
      outcome: "cleared" | "collected";
      amount: number;
      currency: string;
      recordedAt: string;
      actorId?: string;
    } | null = null;
    if (receiptRecord && !receiptRecord.deletedAt) {
      const parsed = z
        .object({
          orderId: z.string(),
          checkoutAttemptId: z.string(),
          method: z.enum(methods),
          outcome: z.enum(["cleared", "collected"]),
          amount: z.int().positive().safe(),
          currency: z.string().length(3),
          actorId: z.string().trim().min(1),
          recordedAt: z.iso.datetime(),
        })
        .safeParse(receiptRecord.doc);
      if (
        !parsed.success ||
        parsed.data.orderId !== orderId ||
        parsed.data.checkoutAttemptId !== orderId ||
        parsed.data.method !== snapshot.data.method ||
        parsed.data.amount !== snapshot.data.dueAmount ||
        parsed.data.currency !== snapshot.data.currency
      ) {
        throw new CmsError("Offline order receipt could not be read safely.", "INTERNAL");
      }
      receipt = {
        outcome: parsed.data.outcome,
        amount: parsed.data.amount,
        currency: parsed.data.currency,
        recordedAt: parsed.data.recordedAt,
        ...(staff ? { actorId: parsed.data.actorId } : null),
      };
    }
    return {
      orderId,
      status: z
        .enum([
          "pending",
          "on-hold",
          "processing",
          "paid",
          "fulfilled",
          "cancelled",
          "refunded",
          "partially_refunded",
        ])
        .parse(order.doc.status),
      paymentStatus: z
        .enum([
          "unpaid",
          "authorized",
          "paid",
          "no_payment_required",
          "failed",
          "refunded",
          "partially_refunded",
        ])
        .parse(order.doc.paymentStatus),
      amount: snapshot.data.dueAmount,
      currency: snapshot.data.currency,
      offlinePayment: snapshot.data,
      receipt,
    };
  });
}

export function readShopperOfflineOrder(storeKey: string, owner: string, orderId: string) {
  return readOfflineOrder(storeKey, orderId, owner);
}

export function readStaffOfflineOrder(storeKey: string, orderId: string) {
  return readOfflineOrder(storeKey, orderId, undefined, true);
}

function offlineReceiptResult(receipt: IndexedDocumentRecord) {
  const parsed = z
    .object({
      orderId: z.string(),
      outcome: z.enum(["cleared", "collected"]),
      amount: z.int().positive().safe(),
      currency: z.enum(catalogCurrencies),
      recordedAt: z.iso.datetime(),
    })
    .parse(receipt.doc);
  return {
    orderId: parsed.orderId,
    status: "paid" as const,
    outcome: parsed.outcome,
    amount: parsed.amount,
    currency: parsed.currency,
    recordedAt: parsed.recordedAt,
  };
}

export async function recordOfflinePayment(
  storeKey: string,
  orderId: string,
  requestId: string,
  observedAmount: number,
  observedCurrency: string,
  expectedOutcome: "cleared" | "collected",
  actorId: string,
) {
  const parsedRequestId = z.uuid().safeParse(requestId);
  const parsedAmount = z.int().positive().safe().safeParse(observedAmount);
  const parsedCurrency = z.enum(catalogCurrencies).safeParse(observedCurrency);
  const parsedActorId = z.string().trim().min(1).max(200).safeParse(actorId);
  if (
    !parsedRequestId.success ||
    !parsedAmount.success ||
    !parsedCurrency.success ||
    !parsedActorId.success
  ) {
    throw new CmsError("Offline receipt details are invalid.", "BAD_REQUEST");
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const [order] = await tx.getDocuments(orderCollection.name, [orderId]);
    if (!order || order.deletedAt || order.doc.offlineStoreKey !== storeKey) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const snapshot = offlineOrderSnapshotSchema.safeParse(order.doc.offlinePayment);
    if (
      !snapshot.success ||
      order.doc.checkoutAttemptId !== orderId ||
      order.doc.amount !== snapshot.data.dueAmount ||
      order.doc.currency !== snapshot.data.currency
    ) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const requiredOutcome = snapshot.data.method === "cod" ? "collected" : "cleared";
    if (requiredOutcome !== expectedOutcome) {
      throw new CmsError(
        "The offline payment method does not accept this receipt type.",
        "CONFLICT",
      );
    }
    if (
      parsedAmount.data !== snapshot.data.dueAmount ||
      parsedCurrency.data !== snapshot.data.currency
    ) {
      throw new CmsError(
        "The observed receipt must match the full due amount and currency.",
        "CONFLICT",
      );
    }

    const receiptRecord = await tx.getDocument(offlinePaymentReceiptCollection.name, orderId);
    if (receiptRecord && !receiptRecord.deletedAt) {
      const receipt = z
        .object({
          orderId: z.string(),
          checkoutAttemptId: z.string(),
          method: z.enum(methods),
          outcome: z.enum(["cleared", "collected"]),
          amount: z.int().positive().safe(),
          currency: z.enum(catalogCurrencies),
          requestId: z.uuid(),
        })
        .parse(receiptRecord.doc);
      if (
        receipt.orderId !== orderId ||
        receipt.checkoutAttemptId !== orderId ||
        receipt.method !== snapshot.data.method ||
        receipt.outcome !== expectedOutcome ||
        receipt.amount !== parsedAmount.data ||
        receipt.currency !== parsedCurrency.data ||
        order.doc.paymentStatus !== "paid"
      ) {
        throw new CmsError(
          "The offline receipt conflicts with the current order state.",
          "CONFLICT",
        );
      }
      return offlineReceiptResult(receiptRecord);
    }
    if (
      order.doc.paymentStatus !== "unpaid" ||
      !["on-hold", "processing"].includes(String(order.doc.status))
    ) {
      throw new CmsError("Offline order is not awaiting payment.", "CONFLICT");
    }
    const [attempt] = await tx.getDocuments(checkoutAttemptCollection.name, [orderId]);
    const attemptReservation = attempt && !attempt.deletedAt ? readReservation(attempt.doc) : null;
    if (
      !attempt ||
      attempt.deletedAt ||
      hasMarketplaceState(attempt.doc) ||
      attemptReservation?.reservationState !== "consumed" ||
      attemptReservation.paymentStatus !== "pending"
    ) {
      throw new CmsError("Offline checkout state is not eligible for receipt.", "CONFLICT");
    }
    const recordedAt = new Date().toISOString();
    const receipt = {
      orderId,
      checkoutAttemptId: orderId,
      method: snapshot.data.method,
      outcome: expectedOutcome,
      amount: parsedAmount.data,
      currency: parsedCurrency.data,
      actorId: parsedActorId.data,
      recordedAt,
      requestId: parsedRequestId.data,
      published: false,
    };
    const writeContext = systemContext("record a verified offline receipt or COD collection");
    await commitDocument(offlinePaymentReceiptCollection.name, orderId, receipt, {
      actor: "tancommerce-offline-receipt",
      expectedRevision: 0,
      expectedPendingVersion: 0,
      ctx: writeContext,
    });
    await commitDocument(
      orderCollection.name,
      orderId,
      {
        ...order.doc,
        status: "processing",
        paymentStatus: "paid",
        paidAt: recordedAt,
        published: false,
      },
      {
        actor: "tancommerce-offline-receipt",
        expectedRevision: checkoutRevision.parse(order.doc._revision),
        expectedPendingVersion: 0,
        ctx: writeContext,
      },
    );
    const effects = z.array(z.string()).safeParse(attempt.doc.completedEffects);
    await commitDocument(
      checkoutAttemptCollection.name,
      orderId,
      {
        ...attempt.doc,
        paymentStatus: "paid",
        reservationState: "consumed",
        completedEffects: [
          ...new Set([...(effects.success ? effects.data : []), "payment", "offline_receipt"]),
        ],
        published: false,
      },
      {
        actor: "tancommerce-offline-receipt",
        expectedRevision: checkoutRevision.parse(attempt.doc._revision),
        expectedPendingVersion: 0,
        ctx: writeContext,
      },
    );
    return {
      orderId,
      status: "paid" as const,
      outcome: expectedOutcome,
      amount: parsedAmount.data,
      currency: parsedCurrency.data,
      recordedAt,
    };
  });
}

export async function requestOfflineRefundOutcome(storeKey: string, orderId: string) {
  const result = await readStaffOfflineOrder(storeKey, orderId);
  return { orderId: result.orderId, status: "manual_reconciliation_required" as const };
}

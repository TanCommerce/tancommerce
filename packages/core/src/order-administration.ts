import type { OrderLineDescription } from "./types.ts";
import {
  readLostStripeDisputeTotal,
  readMarketplaceStripeDisputeScope,
  requireStripeBalanceForFulfillment,
  stripeRefundableBalance,
} from "./stripe-dispute-accounting.ts";
import { checkoutDestinationSchema, checkoutShippingStreetSchema } from "./checkout-destination.ts";
import { storedCheckoutNoteSchema } from "./checkout-note.ts";
import { readOrderFulfillmentLedger } from "./order-fulfillment.ts";
import type { OrderFulfillmentRecord } from "./order-fulfillment.ts";
import { readOrderPickup, readOrderShipmentPackages } from "./order-shipping.ts";
import type { OrderShipmentPackageView } from "./order-shipping.ts";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { readStaffStripeDisputes } from "./staff-order-disputes.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { readOrderRefundComponentOptions } from "./order-refund-components.ts";
import { summarizeOrderCosts } from "./cogs.ts";
import { putTransactionalDocument } from "./transactional-document.ts";
import {
  historicalPaymentSchema,
  historicalRefundSchema,
  historicalShippingSchema,
} from "./historical-paid-order-import.ts";

const revisionSchema = z.int().positive().safe();
const orderAdministrationContext = systemContext("complete an authorized single-store order");

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
export const orderReferenceInput = z.strictObject({
  orderId: idSchema,
  expectedRevision: revisionSchema,
  reference: z
    .string()
    .trim()
    .max(120)
    .refine((value) => {
      for (const character of value) {
        const code = character.codePointAt(0) ?? 0;
        if (code < 32 || code === 127) {
          return false;
        }
      }
      return true;
    }, "Reference must not contain control characters."),
});
const statusSchema = z.enum([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
const shopperKindSchema = z.enum(["guest", "account"]);
const paymentStatusSchema = z.enum([
  "unpaid",
  "authorized",
  "paid",
  "no_payment_required",
  "failed",
  "refunded",
  "partially_refunded",
]);
const refundMethodSchema = z.enum([
  "manual_offline",
  "pos_cash",
  "stripe",
  "marketplace",
  "unsupported",
]);
export const staffOrderPaymentStatusSchema = paymentStatusSchema;
export const staffOrderSalesChannelSchema = z.enum(["online", "pos"]);

type StaffOrderFilters = {
  paymentStatus?: z.infer<typeof paymentStatusSchema>;
  salesChannel?: z.infer<typeof staffOrderSalesChannelSchema>;
  currency?: string;
  amountMin?: number;
  amountMax?: number;
  placedAtFrom?: string;
  placedAtBefore?: string;
};

const fulfillmentStatusSchema = z.enum(["ready", "exception"]);
const emptyObjectSchema = z.strictObject({});
const stripeAccountSchema = z.string().regex(/^acct_[a-zA-Z0-9]+$/);
const stripeSessionSchema = z.string().regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/);
const stripeIntentSchema = z.string().regex(/^pi_[a-zA-Z0-9_]+$/);
const stripeSessionModeSchema = z.object({ livemode: z.boolean() });
const offlinePaymentSchema = z.object({ method: z.enum(["bank_transfer", "cheque", "cod"]) });
type RefundMethodOrderSource = {
  marketplaceSettlementEventId?: unknown;
  marketplaceRefundedAmount?: unknown;
  marketplaceAllocation?: unknown;
  marketplaceRouting?: unknown;
  paymentStatus?: unknown;
  salesChannel?: unknown;
  posCash?: unknown;
  offlineStoreKey?: unknown;
  offlinePayment?: unknown;
  stripePaymentIntentId?: unknown;
};
const orderLineSchema = z
  .object({
    variantId: idSchema,
    productId: idSchema.optional(),
    attributeTermIds: variationTermIdsSchema.optional(),
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().positive().safe().optional(),
    unitAmount: z.int().nonnegative().safe(),
    unitCostAmount: z.int().nonnegative().safe().nullable().optional(),
  })
  .refine(
    (item) => item.backorderedQuantity === undefined || item.backorderedQuantity <= item.quantity,
  );

export type StoreOrderSummary = {
  orderId: string;
  orderNumber: string;
  status: z.infer<typeof statusSchema>;
  paymentStatus: z.infer<typeof paymentStatusSchema>;
  fulfillmentStatus: z.infer<typeof fulfillmentStatusSchema>;
  amount: number;
  refundedAmount: number;
  currency: string;
  itemCount: number;
  fulfillmentBlockedByDispute?: true;
};

export type StoreOrderDetail = StoreOrderSummary & {
  stripeDisputes?: Awaited<ReturnType<typeof readStaffStripeDisputes>>;
  revision?: number;
  merchantReference?: string;
  pickup?: NonNullable<ReturnType<typeof readOrderPickup>>;
  shippingDestination?: z.output<typeof checkoutDestinationSchema>;
  shippingStreet?: z.output<typeof checkoutShippingStreetSchema>;
  shipmentPackages?: Array<OrderShipmentPackageView>;
  fulfillments?: Array<OrderFulfillmentRecord>;
  refundMethod: z.infer<typeof refundMethodSchema>;
  stripeDisputeBalance?: { lostAmount: number; netCollectedAmount: number };
  refundHistory?: Array<{
    requestId: string;
    amount: number;
    method: "manual" | "stripe" | "historical";
    requestedAt: number;
    refundedAt?: number;
    reason?: string;
  }>;
  customerEmail?: string;
  customerNote?: string;
  costTotal: number | null;
  refundedCostTotal: number | null;
  items: Array<
    z.infer<typeof orderLineSchema> & {
      descriptions?: Array<OrderLineDescription>;
      refundedQuantity: number;
      costAmount: number | null;
      refundedCostAmount: number | null;
    }
  >;
  refundComponents?: {
    required: boolean;
    items: Array<{
      variantId: string;
      quantity: number;
      amount: number;
      taxAmount: number;
      sourceQuantity: number;
      sourceAmount: number;
      closeRoundingResidue: boolean;
    }>;
    shipping?: { amount: number; taxAmount: number };
    fees: Array<{ id: string; name: string; amount: number; taxAmount: number }>;
  };
};

function hasMarketplaceOrderState(value: RefundMethodOrderSource) {
  const settlementId = value.marketplaceSettlementEventId;
  const refundAmount = value.marketplaceRefundedAmount;
  return (
    (typeof settlementId === "string" && settlementId.trim().length > 0) ||
    (typeof refundAmount === "number" && refundAmount !== 0) ||
    [value.marketplaceAllocation, value.marketplaceRouting].some(
      (item) => item !== undefined && item !== null && !emptyObjectSchema.safeParse(item).success,
    )
  );
}

function orderRefundMethod(
  order: RefundMethodOrderSource,
  attempt?: Parameters<typeof hasMarketplaceState>[0],
) {
  const paymentStatus = paymentStatusSchema.safeParse(order.paymentStatus);
  if (
    !paymentStatus.success ||
    !["paid", "partially_refunded", "refunded"].includes(paymentStatus.data)
  ) {
    return "unsupported" as const;
  }
  if ((attempt && hasMarketplaceState(attempt)) || hasMarketplaceOrderState(order)) {
    return "marketplace" as const;
  }
  if (order.salesChannel === "pos" && order.posCash && attempt?.posCash) {
    return "pos_cash" as const;
  }
  const offlineStoreKey =
    typeof order.offlineStoreKey === "string" ? order.offlineStoreKey.trim() : "";
  if (offlineStoreKey && offlinePaymentSchema.safeParse(order.offlinePayment).success) {
    return "manual_offline" as const;
  }

  const paymentIntent = stripeIntentSchema.safeParse(order.stripePaymentIntentId);
  const account = stripeAccountSchema.safeParse(attempt?.stripeAccountId);
  const session = stripeSessionSchema.safeParse(attempt?.stripeSessionId);
  const mode = stripeSessionModeSchema.safeParse(attempt?.stripeSessionOptions);
  if (
    paymentIntent.success &&
    account.success &&
    session.success &&
    mode.success &&
    session.data.startsWith(mode.data.livemode ? "cs_live_" : "cs_test_")
  ) {
    return "stripe" as const;
  }
  return "unsupported" as const;
}

function readOrderFields(
  orderId: string,
  value: unknown,
  refundMethod: z.infer<typeof refundMethodSchema>,
  refundComponents?: StoreOrderDetail["refundComponents"],
  describeOrderLine?: (configuration: unknown) => Array<OrderLineDescription>,
): StoreOrderDetail {
  const parsed = z
    .object({
      _revision: revisionSchema.optional(),
      merchantReference: z.string().max(120).optional(),
      orderNumber: z.string().trim().min(1).max(256),
      customerNote: storedCheckoutNoteSchema,
      customerEmail: z.preprocess(
        (email) => (email === "" ? undefined : email),
        z.email().max(254).optional(),
      ),
      status: statusSchema,
      paymentStatus: paymentStatusSchema,
      fulfillmentStatus: fulfillmentStatusSchema,
      amount: z.int().nonnegative().safe(),
      refundedAmount: z.int().nonnegative().safe().default(0),
      currency: z.string().regex(/^[A-Z]{3}$/),
      items: z.array(orderLineSchema.extend({ configuration: z.unknown().optional() })).max(500),
      refundLedger: z.unknown().optional(),
      pricingSnapshot: z.unknown().optional(),
      carrierShipments: z.unknown().optional(),
      fulfillmentLedger: z.unknown().optional(),
    })
    .safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Order data is unavailable.", "CONFLICT");
  }
  let costSummary: ReturnType<typeof summarizeOrderCosts> | undefined;
  try {
    costSummary = summarizeOrderCosts({
      orderId,
      items: parsed.data.items,
      refundLedger: parsed.data.refundLedger,
    });
  } catch {
    // Cost reporting is optional for legacy and corrupted historical records.
    costSummary = undefined;
  }
  const shipmentPackages = readOrderShipmentPackages(parsed.data);
  const costsByVariant = new Map(costSummary?.items.map((item) => [item.variantId, item]));
  return {
    orderId,
    ...(parsed.data._revision !== undefined ? { revision: parsed.data._revision } : null),
    ...(parsed.data.merchantReference
      ? { merchantReference: parsed.data.merchantReference }
      : null),
    orderNumber: parsed.data.orderNumber,
    status: parsed.data.status,
    paymentStatus: parsed.data.paymentStatus,
    fulfillmentStatus: parsed.data.fulfillmentStatus,
    amount: parsed.data.amount,
    refundedAmount: parsed.data.refundedAmount,
    currency: parsed.data.currency,
    itemCount: parsed.data.items.length,
    refundMethod,
    ...(shipmentPackages.length ? { shipmentPackages } : null),
    ...(Array.isArray(parsed.data.fulfillmentLedger) && parsed.data.fulfillmentLedger.length
      ? { fulfillments: readOrderFulfillmentLedger(parsed.data) }
      : null),
    costTotal: costSummary?.costTotal ?? null,
    refundedCostTotal: costSummary?.refundedCostTotal ?? null,
    ...(parsed.data.customerEmail ? { customerEmail: parsed.data.customerEmail } : null),
    ...(parsed.data.customerNote ? { customerNote: parsed.data.customerNote } : null),
    ...(refundComponents ? { refundComponents } : null),
    items: parsed.data.items.map((item) => ({
      ...(() => {
        if (!describeOrderLine || item.configuration === undefined) {
          return {};
        }
        try {
          const descriptions = z
            .array(
              z.strictObject({
                label: z.string().min(1).max(200),
                value: z.string().max(10_000),
                attachment: z
                  .strictObject({
                    extensionId: z.literal("product-add-ons"),
                    groupId: idSchema,
                    fieldKey: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
                  })
                  .optional(),
              }),
            )
            .max(100)
            .parse(describeOrderLine(item.configuration));
          return descriptions.length ? { descriptions } : {};
        } catch {
          throw new CmsError("Order line descriptions are unavailable.", "INTERNAL");
        }
      })(),
      variantId: item.variantId,
      ...(item.productId ? { productId: item.productId } : null),
      ...(item.attributeTermIds ? { attributeTermIds: item.attributeTermIds } : null),
      quantity: item.quantity,
      ...(item.backorderedQuantity !== undefined
        ? { backorderedQuantity: item.backorderedQuantity }
        : null),
      unitAmount: item.unitAmount,
      ...(item.unitCostAmount !== undefined ? { unitCostAmount: item.unitCostAmount } : null),
      refundedQuantity: costsByVariant.get(item.variantId)?.refundedQuantity ?? 0,
      costAmount: costsByVariant.get(item.variantId)?.costAmount ?? null,
      refundedCostAmount: costsByVariant.get(item.variantId)?.refundedCostAmount ?? null,
    })),
  };
}

async function readAuthorizedStoreOrderRecord(value: {
  orderId: string;
  describeOrderLine?: (configuration: unknown) => Array<OrderLineDescription>;
  includeDisputeBalance?: boolean;
  includeShippingDestination?: boolean;
  filters?: StaffOrderFilters;
  includeStripeDisputes?: boolean;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(value.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (!order || order.deletedAt || order.doc.published === true) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    const {
      paymentStatus,
      salesChannel,
      currency,
      amountMin,
      amountMax,
      placedAtFrom,
      placedAtBefore,
    } = value.filters ?? {};
    const amount = order.doc.amount;
    const placedAt = z.iso.datetime().safeParse(order.doc.placedAt);
    if (
      !allowed ||
      (paymentStatus !== undefined && order.doc.paymentStatus !== paymentStatus) ||
      (salesChannel !== undefined && (order.doc.salesChannel ?? "online") !== salesChannel) ||
      (currency !== undefined && order.doc.currency !== currency) ||
      (amountMin !== undefined && (typeof amount !== "number" || amount < amountMin)) ||
      (amountMax !== undefined && (typeof amount !== "number" || amount > amountMax)) ||
      (placedAtFrom !== undefined &&
        (!placedAt.success || Date.parse(placedAt.data) < Date.parse(placedAtFrom))) ||
      (placedAtBefore !== undefined &&
        (!placedAt.success || Date.parse(placedAt.data) >= Date.parse(placedAtBefore)))
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const paidAt = z.iso.datetime().safeParse(order.doc.paidAt);
    const completedAt = z.iso.datetime().safeParse(order.doc.completedAt);
    const shopperKind = shopperKindSchema.safeParse(order.doc.shopperKind);
    const attemptId = idSchema.safeParse(order.doc.checkoutAttemptId);
    const attempt = attemptId.success
      ? await transaction.getDocument(checkoutAttemptCollection.name, attemptId.data)
      : null;
    const refundMethod = orderRefundMethod(
      order.doc,
      attempt && !attempt.deletedAt ? attempt.doc : undefined,
    );
    const storedLedger = order.doc.refundLedger;
    const ledger = orderRefundLedgerSchema.safeParse(
      storedLedger === undefined ||
        storedLedger === null ||
        emptyObjectSchema.safeParse(storedLedger).success
        ? { orderId, entries: [] }
        : storedLedger,
    );
    const recordedLedgerTotal = ledger.success
      ? ledger.data.entries
          .filter((entry) => entry.status === "recorded")
          .reduce((total, entry) => total + BigInt(entry.amount), 0n)
      : -1n;
    const storedRefundedAmount = z
      .int()
      .nonnegative()
      .safe()
      .safeParse(order.doc.refundedAmount ?? 0);
    const refundComponents =
      attempt &&
      !attempt.deletedAt &&
      (refundMethod === "manual_offline" ||
        refundMethod === "pos_cash" ||
        refundMethod === "stripe") &&
      ledger.success &&
      ledger.data.orderId === orderId &&
      storedRefundedAmount.success &&
      recordedLedgerTotal === BigInt(storedRefundedAmount.data)
        ? (readOrderRefundComponentOptions({
            quote: attempt.doc.quote,
            orderItems: order.doc.items,
            orderAmount: Number(order.doc.amount),
            currency: String(order.doc.currency),
            entries: ledger.data.entries,
          }) ?? undefined)
        : undefined;
    const detail = readOrderFields(
      orderId,
      order.doc,
      refundMethod,
      refundComponents,
      value.describeOrderLine,
    );
    const marketplaceScope =
      refundMethod === "marketplace" ? readMarketplaceStripeDisputeScope(attempt?.doc) : null;
    const mode = z.object({ livemode: z.boolean() }).safeParse(attempt?.doc.stripeSessionOptions);
    const account = attempt?.doc.stripeAccountId;
    const disputeScope =
      marketplaceScope ??
      (refundMethod === "stripe" && mode.success && typeof account === "string"
        ? { account, livemode: mode.data.livemode }
        : null);
    if (value.includeDisputeBalance && disputeScope) {
      const lost = await readLostStripeDisputeTotal(transaction, {
        orderId,
        ...disputeScope,
        currency: detail.currency,
      });
      if (lost > 0n) {
        const marketplaceRefunded = z
          .int()
          .nonnegative()
          .safe()
          .nullish()
          .safeParse(order.doc.marketplaceRefundedAmount);
        if (marketplaceScope && !marketplaceRefunded.success) {
          throw new CmsError("Marketplace refund totals are unavailable.", "CONFLICT");
        }
        const refunded = marketplaceScope
          ? (marketplaceRefunded.data ?? detail.refundedAmount)
          : detail.refundedAmount;
        const netBeforeLoss = Math.max(0, detail.amount - refunded);
        const netCollectedAmount = stripeRefundableBalance(netBeforeLoss, 0n, 0n, lost);
        if (!marketplaceScope && netCollectedAmount === 0) {
          detail.fulfillmentBlockedByDispute = true;
        }
        detail.stripeDisputeBalance = {
          lostAmount: netBeforeLoss - netCollectedAmount,
          netCollectedAmount,
        };
      }
    }
    const pickup = readOrderPickup(order.doc.pricingSnapshot);
    if (pickup) {
      detail.pickup = pickup;
    }
    if (
      value.includeShippingDestination &&
      !pickup &&
      attemptId.success &&
      attemptId.data === orderId &&
      attempt &&
      !attempt.deletedAt &&
      attempt.doc.published === false
    ) {
      const destination = checkoutDestinationSchema.safeParse(attempt.doc.shippingDestination);
      if (destination.success) {
        detail.shippingDestination = destination.data;
        const street = checkoutShippingStreetSchema.safeParse(attempt.doc.shippingStreet);
        if (street.success) {
          detail.shippingStreet = street.data;
        }
      }
    }
    if (value.includeStripeDisputes && attempt && !attempt.deletedAt) {
      const account = stripeAccountSchema.safeParse(attempt.doc.stripeAccountId);
      const mode = stripeSessionModeSchema.safeParse(attempt.doc.stripeSessionOptions);
      if (account.success && mode.success) {
        detail.stripeDisputes = await readStaffStripeDisputes(transaction, {
          orderId,
          account: account.data,
          livemode: mode.data.livemode,
          currency: detail.currency,
        }).catch(() => null);
      }
    }
    if (
      ledger.success &&
      ledger.data.orderId === orderId &&
      storedRefundedAmount.success &&
      recordedLedgerTotal === BigInt(storedRefundedAmount.data)
    ) {
      const recorded = ledger.data.entries.filter((entry) => entry.status === "recorded");
      if (recorded.length > 0 && recorded.every((entry) => entry.currency === detail.currency)) {
        detail.refundHistory = recorded
          .map((entry) => ({
            requestId: entry.requestId,
            amount: entry.amount,
            method: entry.method ?? "manual",
            requestedAt: entry.createdAt,
            ...(entry.refundedAt !== undefined ? { refundedAt: entry.refundedAt } : null),
            ...(entry.reason !== undefined ? { reason: entry.reason } : null),
          }))
          .sort((a, b) => (b.refundedAt ?? b.requestedAt) - (a.refundedAt ?? a.requestedAt));
      }
    }
    return {
      detail,
      ...(placedAt.success ? { placedAt: placedAt.data } : null),
      ...(paidAt.success ? { paidAt: paidAt.data } : null),
      ...(completedAt.success ? { completedAt: completedAt.data } : null),
      shopperKind: shopperKind.success ? shopperKind.data : null,
      historicalPayment: order.doc.historicalPayment,
      historicalRefund: order.doc.historicalRefund,
      historicalShipping: order.doc.historicalShipping,
      pricingSnapshot: order.doc.pricingSnapshot,
      refundLedger: order.doc.refundLedger,
      marketplaceRefundedAmount: order.doc.marketplaceRefundedAmount,
    };
  });
}

export async function readAuthorizedStoreOrder(value: {
  describeOrderLine?: (configuration: unknown) => Array<OrderLineDescription>;
  orderId: string;
  includeShippingDestination?: boolean;
  filters?: StaffOrderFilters;
  includeStripeDisputes?: boolean;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  return (await readAuthorizedStoreOrderRecord({ ...value, includeDisputeBalance: true })).detail;
}

/** Return only financial fields needed for an authorized migration comparison. */
export async function readAuthorizedStoreOrderMigrationEvidence(
  value: Parameters<typeof readAuthorizedStoreOrderRecord>[0],
) {
  const {
    detail,
    pricingSnapshot,
    historicalPayment,
    historicalRefund,
    historicalShipping,
    paidAt,
  } = await readAuthorizedStoreOrderRecord(value);
  const payment = historicalPaymentSchema.safeParse(historicalPayment);
  const refund = historicalRefundSchema.safeParse(historicalRefund);
  const shipping = historicalShippingSchema.safeParse(historicalShipping);
  const amount = z.int().nonnegative().safe();
  const taxPart = z.object({
    variantId: z.string().min(1),
    taxAmount: amount,
    taxClass: z.string().optional(),
    taxes: z
      .array(z.object({ rateId: z.string().min(1), amount }))
      .max(100)
      .optional(),
  });
  const snapshot = z
    .object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      subtotal: amount,
      payableAmount: amount,
      adjustments: z.object({
        shipping: amount,
        discount: amount,
        tax: amount,
        fees: z
          .array(z.object({ name: z.string().min(1).max(160), amount, taxAmount: amount }))
          .max(100)
          .optional(),
        taxBreakdown: z
          .object({
            priceBasis: z.enum(["exclusive", "inclusive"]).default("exclusive"),
            lines: z.array(taxPart).max(500),
            shipping: z.object({
              taxAmount: amount,
              taxClass: z.string().nullable().optional(),
              netAmount: amount.optional(),
              grossAmount: amount.optional(),
              taxes: z
                .array(z.object({ rateId: z.string().min(1), amount }))
                .max(100)
                .optional(),
            }),
            taxAmount: amount,
          })
          .optional(),
      }),
      coupon: z
        .object({
          code: z.string().optional(),
          discountType: z.enum(["percent", "fixed_product", "fixed_cart"]).optional(),
          ruleRevision: z.int().positive().safe().optional(),
          discount: amount,
          lineDiscounts: z.array(z.object({ variantId: z.string().min(1), amount })).max(500),
        })
        .optional(),
    })
    .safeParse(pricingSnapshot);
  if (!snapshot.success) {
    throw new CmsError("Order pricing evidence is unavailable.", "CONFLICT");
  }
  return {
    orderId: detail.orderId,
    currency: detail.currency,
    amount: detail.amount,
    status: detail.status,
    paymentStatus: detail.paymentStatus,
    ...(payment.success && paidAt ? { historicalPayment: payment.data, paidAt } : null),
    ...(refund.success ? { historicalRefund: refund.data } : null),
    ...(shipping.success ? { historicalShipping: shipping.data } : null),
    items: detail.items.map(({ variantId, quantity, unitAmount }) => ({
      variantId,
      quantity,
      unitAmount,
    })),
    pricing: snapshot.data,
  };
}

export async function readAuthorizedStoreOrderForRevenue(
  value: Parameters<typeof readAuthorizedStoreOrderRecord>[0],
) {
  const { detail, paidAt, placedAt } = await readAuthorizedStoreOrderRecord(value);
  return { summary: storeOrderSummary(detail), paymentTime: paidAt ?? placedAt };
}

/** Read a sanitized order summary and placement timestamp for date-filtered reports. */
export async function readAuthorizedStoreOrderForReport(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { detail, placedAt, pricingSnapshot, refundLedger, marketplaceRefundedAmount } =
    await readAuthorizedStoreOrderRecord({ ...value, includeDisputeBalance: true });
  if (!placedAt) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return {
    summary: storeOrderSummary(detail),
    placedAt,
    stripeDisputeLostAmount: detail.stripeDisputeBalance?.lostAmount ?? 0,
    isMarketplace: detail.refundMethod === "marketplace",
    pricingSnapshot,
    refundLedger,
    marketplaceRefundedAmount,
  };
}

/** Read only the authorized order summary and stored refund events for refund activity reporting. */
export async function readAuthorizedStoreOrderRefundActivity(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { detail, refundLedger } = await readAuthorizedStoreOrderRecord(value);
  return {
    summary: storeOrderSummary(detail),
    refundLedger,
    isMarketplace: detail.refundMethod === "marketplace",
  };
}

/** Read only the recorded shopper classification after the host authorizes the order row. */
export async function readAuthorizedStoreOrderCustomerReport(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { detail, placedAt, shopperKind } = await readAuthorizedStoreOrderRecord(value);
  if (!placedAt) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return {
    summary: storeOrderSummary(detail),
    placedAt,
    shopperKind,
    ...(detail.customerEmail ? { customerEmail: detail.customerEmail } : null),
  };
}

/** Read the original pricing snapshot only after the host authorizes a report row. */
export async function readAuthorizedStoreOrderTaxForReport(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { detail, placedAt, pricingSnapshot, refundLedger, marketplaceRefundedAmount } =
    await readAuthorizedStoreOrderRecord(value);
  if (!placedAt) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return {
    summary: storeOrderSummary(detail),
    placedAt,
    pricingSnapshot,
    refundLedger,
    isMarketplace: detail.refundMethod === "marketplace",
    marketplaceRefundedAmount,
  };
}

/** Read only saved product and refund facts after the host authorizes the order row. */
export async function readAuthorizedStoreOrderProductSalesForReport(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const {
    detail,
    placedAt,
    paidAt,
    completedAt,
    pricingSnapshot,
    refundLedger,
    marketplaceRefundedAmount,
  } = await readAuthorizedStoreOrderRecord(value);
  if (!placedAt) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return {
    summary: storeOrderSummary(detail),
    placedAt,
    ...(paidAt ? { paidAt } : null),
    ...(completedAt ? { completedAt } : null),
    items: detail.items,
    pricingSnapshot,
    refundLedger,
    marketplaceRefundedAmount,
  };
}

export function storeOrderSummary(detail: StoreOrderDetail): StoreOrderSummary {
  return {
    orderId: detail.orderId,
    orderNumber: detail.orderNumber,
    status: detail.status,
    paymentStatus: detail.paymentStatus,
    fulfillmentStatus: detail.fulfillmentStatus,
    amount: detail.amount,
    refundedAmount: detail.refundedAmount,
    currency: detail.currency,
    itemCount: detail.itemCount,
    ...(detail.fulfillmentBlockedByDispute ? { fulfillmentBlockedByDispute: true as const } : null),
  };
}

/** Mark a paid, single-store order complete without changing payment or inventory state. */
/** Update only the merchant's reference, preserving the raw order and extension snapshots. */
export async function updateAuthorizedOrderReference(value: {
  input: z.infer<typeof orderReferenceInput>;
  actorId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { orderId, expectedRevision, reference } = orderReferenceInput.parse(value.input);
  const actorId = idSchema.parse(value.actorId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Order editing requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(orderCollection.name);
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published === true ||
      order.doc.checkoutAttemptId !== orderId
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const title = z.string().min(1).max(256).safeParse(order.doc.orderNumber);
    if (!title.success) {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    const next = await putTransactionalDocument({
      tx: transaction,
      collection: orderCollection.name,
      id: orderId,
      title: title.data,
      existing: order,
      expectedRevision,
      document: {
        merchantReference: reference,
        merchantReferenceUpdatedAt: new Date().toISOString(),
        merchantReferenceUpdatedBy: actorId,
      },
    });
    return { reference, revision: revisionSchema.parse(next._revision) };
  });
}

export async function markAuthorizedStoreOrderFulfilled(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(value.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published === true ||
      order.doc.checkoutAttemptId !== orderId
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }

    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }

    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    if (!attempt || attempt.deletedAt) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    if (hasMarketplaceState(attempt.doc)) {
      throw new CmsError("Marketplace fulfillment uses its seller workflow.", "CONFLICT");
    }

    let reservation: ReturnType<typeof readReservation>;
    try {
      reservation = readReservation(attempt.doc);
    } catch {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    const status = statusSchema.safeParse(order.doc.status);
    const paymentStatus = paymentStatusSchema.safeParse(order.doc.paymentStatus);
    const fulfillmentStatus = fulfillmentStatusSchema.safeParse(order.doc.fulfillmentStatus);
    if (!status.success || !paymentStatus.success || !fulfillmentStatus.success) {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    if (
      reservation.paymentStatus !== paymentStatus.data ||
      !["paid", "no_payment_required"].includes(paymentStatus.data) ||
      fulfillmentStatus.data !== "ready"
    ) {
      throw new CmsError("Order is not eligible for completion.", "CONFLICT");
    }
    if (status.data === "fulfilled") {
      return { status: "already_fulfilled" as const };
    }
    if (
      order.doc.fulfillmentLedger !== null &&
      order.doc.fulfillmentLedger !== undefined &&
      !z.strictObject({}).safeParse(order.doc.fulfillmentLedger).success &&
      (!Array.isArray(order.doc.fulfillmentLedger) || order.doc.fulfillmentLedger.length > 0)
    ) {
      throw new CmsError(
        "Record the remaining fulfillment quantities before completing this order.",
        "CONFLICT",
      );
    }
    if (status.data !== "processing" && status.data !== "paid") {
      throw new CmsError("Order is not eligible for completion.", "CONFLICT");
    }

    await requireStripeBalanceForFulfillment(transaction, orderId, order.doc, attempt.doc);

    await commitDocument(
      orderCollection.name,
      orderId,
      {
        ...order.doc,
        status: "fulfilled",
        completedAt: new Date().toISOString(),
        published: false,
      },
      {
        actor: "tancommerce-order-admin",
        ctx: orderAdministrationContext,
        expectedRevision: revisionSchema.parse(order.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { status: "fulfilled" as const };
  });
}

/** Read one extension's stored line data after the host authorizes the order. */
export async function readAuthorizedOrderLineConfiguration(input: {
  orderId: string;
  lineIndex: number;
  extensionId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(input.orderId);
  const lineIndex = z.int().min(0).max(499).parse(input.lineIndex);
  const extensionId = z.string().min(1).max(100).parse(input.extensionId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (!order || order.deletedAt || order.doc.published === true) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await input.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const items = z
      .array(
        orderLineSchema.extend({
          configuration: z.record(z.string(), z.json()).optional(),
        }),
      )
      .max(500)
      .safeParse(order.doc.items);
    const item = items.success ? items.data[lineIndex] : undefined;
    if (!item || item.configuration?.[extensionId] === undefined) {
      throw new CmsError("Order line not found.", "NOT_FOUND");
    }
    return item.configuration[extensionId];
  });
}

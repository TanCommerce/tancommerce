import { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { stripeTaxRefundEvent } from "./stripe-tax-refund-dispatch.ts";
import {
  readLostStripeDisputeTotal,
  stripeRefundableBalance,
} from "./stripe-dispute-accounting.ts";
import { CmsError, defineOp } from "@tanstack/cms-core";
import {
  commitDocument,
  enqueueEvent,
  kickDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  checkoutAttemptCollection,
  orderCollection,
  stripeOrderDisputeCollection,
} from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import {
  orderRefundComponentSelectionSchema,
  resolveOrderRefundComponents,
} from "./order-refund-components.ts";
import {
  completeOrderRefundRestock,
  orderRefundDigest,
  orderRefundEntrySchema,
  orderRefundLedgerSchema,
  requireStaffRefundAccess,
} from "./order-refund-ops.ts";
import type { OrderRefundConfig } from "./types.ts";

const context = systemContext("request a single-store Stripe order refund");
const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const inputSchema = z.strictObject({
  orderId: idSchema,
  requestId: z.uuid(),
  amount: z.int().positive().safe(),
  components: orderRefundComponentSelectionSchema.optional(),
  restock: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
const emptyObjectSchema = z.strictObject({});
const paymentStatusSchema = z.enum(["paid", "partially_refunded", "refunded"]);
const orderStatusSchema = z.enum([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
const stripeAccountSchema = z.string().regex(/^acct_[a-zA-Z0-9]+$/);
const stripeSessionSchema = z.string().regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/);
const paymentIntentSchema = z.string().regex(/^pi_[a-zA-Z0-9_]+$/);
const paymentStateDocumentSchema = z.object({
  amount: z.unknown(),
  currency: z.unknown(),
  paymentStatus: z.unknown(),
  status: z.unknown(),
  refundLedger: z.unknown().optional().nullable(),
  refundedAmount: z.unknown().optional().nullable(),
});
const stripeOrderDocumentSchema = z.object({
  checkoutAttemptId: z.unknown(),
  stripePaymentIntentId: z.unknown(),
  marketplaceSettlementEventId: z.unknown().optional(),
  marketplaceRefundedAmount: z.unknown().optional().nullable(),
  marketplaceAllocation: z.unknown().optional(),
  marketplaceRouting: z.unknown().optional(),
  offlineStoreKey: z.unknown().optional(),
  offlinePayment: z.unknown().optional(),
});
const stripeAttemptDocumentSchema = z.object({
  stripeAccountId: z.unknown(),
  stripeSessionId: z.unknown(),
  stripeSessionOptions: z.unknown(),
});

type RefundProviderOutcome =
  | {
      status: "observed";
      refundId: string;
      providerStatus: "pending" | "requires_action" | "succeeded" | "failed" | "canceled";
      providerCreatedAt: number;
    }
  | { status: "not_started" | "unknown" | "unresolved" };

type RefundLedger = z.infer<typeof orderRefundLedgerSchema>;

function amountTotal(entries: RefundLedger["entries"], kind: "confirmed" | "reserved") {
  return entries.reduce((sum, entry) => {
    const included =
      kind === "confirmed"
        ? entry.status === "recorded"
        : entry.status === "provider_pending" || entry.status === "provider_unknown";
    return included ? sum + BigInt(entry.amount) : sum;
  }, 0n);
}

function ledgerFromDocument(orderId: string, value: unknown) {
  if (value === undefined || value === null || emptyObjectSchema.safeParse(value).success) {
    return { orderId, entries: [] } as RefundLedger;
  }
  const parsed = orderRefundLedgerSchema.safeParse(value);
  if (!parsed.success || parsed.data.orderId !== orderId) {
    throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
  }
  return parsed.data;
}

function readPaymentState(orderId: string, value: unknown) {
  const parsedDocument = paymentStateDocumentSchema.safeParse(value);
  if (!parsedDocument.success) {
    throw new CmsError("Refund order data is unavailable.", "CONFLICT");
  }
  const doc = parsedDocument.data;
  const amount = z.int().positive().safe().safeParse(doc.amount);
  const currency = z
    .string()
    .regex(/^[A-Z]{3}$/)
    .safeParse(doc.currency);
  const paymentStatus = paymentStatusSchema.safeParse(doc.paymentStatus);
  const orderStatus = orderStatusSchema.safeParse(doc.status);
  if (!amount.success || !currency.success || !paymentStatus.success || !orderStatus.success) {
    throw new CmsError("Refund order data is unavailable.", "CONFLICT");
  }
  const ledger = ledgerFromDocument(orderId, doc.refundLedger);
  const confirmed = amountTotal(ledger.entries, "confirmed");
  const reserved = amountTotal(ledger.entries, "reserved");
  const refundedAmount =
    doc.refundedAmount === undefined || doc.refundedAmount === null
      ? { success: true as const, data: 0 }
      : z.int().nonnegative().safe().safeParse(doc.refundedAmount);
  const expectedPaymentStatus =
    confirmed === 0n
      ? "paid"
      : confirmed === BigInt(amount.data)
        ? "refunded"
        : "partially_refunded";
  if (
    confirmed + reserved > BigInt(amount.data) ||
    confirmed + reserved > BigInt(Number.MAX_SAFE_INTEGER) ||
    ledger.entries.some((entry) => entry.currency !== currency.data) ||
    !refundedAmount.success ||
    refundedAmount.data !== Number(confirmed) ||
    paymentStatus.data !== expectedPaymentStatus
  ) {
    throw new CmsError("Refund ledger and order payment state are inconsistent.", "CONFLICT");
  }
  return {
    amount: amount.data,
    currency: currency.data,
    paymentStatus: paymentStatus.data,
    orderStatus: orderStatus.data,
    ledger,
    confirmed,
    reserved,
  };
}

async function authorize(
  config: OrderRefundConfig,
  staff: ReturnType<typeof requireStaffRefundAccess>,
  transaction: Parameters<OrderRefundConfig["authorize"]>[0]["transaction"],
  orderId: string,
) {
  let allowed: boolean;
  try {
    allowed =
      (await config.authorize({
        session: staff.session,
        request: staff.request,
        transaction,
        orderId,
        action: "request_stripe",
      })) === true;
  } catch {
    throw new CmsError("Order refund authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
}

function stripeIdentity(orderValue: unknown, attemptValue: unknown) {
  const parsedOrder = stripeOrderDocumentSchema.safeParse(orderValue);
  const parsedAttempt = stripeAttemptDocumentSchema.safeParse(attemptValue);
  if (!parsedOrder.success || !parsedAttempt.success) {
    throw new CmsError("Refund order payment identity is unavailable.", "CONFLICT");
  }
  const order = parsedOrder.data;
  const attempt = parsedAttempt.data;
  const attemptId = idSchema.safeParse(order.checkoutAttemptId);
  const account = stripeAccountSchema.safeParse(attempt.stripeAccountId);
  const session = stripeSessionSchema.safeParse(attempt.stripeSessionId);
  const intent = paymentIntentSchema.safeParse(order.stripePaymentIntentId);
  const mode = z.object({ livemode: z.boolean() }).safeParse(attempt.stripeSessionOptions);
  const settlementEvent = order.marketplaceSettlementEventId;
  const hasSettlementEvent =
    typeof settlementEvent === "string"
      ? settlementEvent.trim().length > 0
      : settlementEvent !== undefined &&
        settlementEvent !== null &&
        !emptyObjectSchema.safeParse(settlementEvent).success;
  const marketplaceRefundTotal = order.marketplaceRefundedAmount;
  const hasMarketplaceRefund =
    typeof marketplaceRefundTotal === "number"
      ? marketplaceRefundTotal !== 0
      : marketplaceRefundTotal !== undefined &&
        marketplaceRefundTotal !== null &&
        !emptyObjectSchema.safeParse(marketplaceRefundTotal).success;
  const hasMarketplaceOrderState =
    hasSettlementEvent ||
    hasMarketplaceRefund ||
    [order.marketplaceAllocation, order.marketplaceRouting].some(
      (value) =>
        value !== undefined && value !== null && !emptyObjectSchema.safeParse(value).success,
    );
  if (
    !attemptId.success ||
    !account.success ||
    !session.success ||
    !intent.success ||
    !mode.success ||
    !session.data.startsWith(mode.data.livemode ? "cs_live_" : "cs_test_") ||
    hasMarketplaceOrderState ||
    (typeof order.offlineStoreKey === "string" && order.offlineStoreKey.trim().length > 0) ||
    (order.offlinePayment !== undefined &&
      order.offlinePayment !== null &&
      !emptyObjectSchema.safeParse(order.offlinePayment).success)
  ) {
    throw new CmsError("Refund is limited to confirmed single-store Stripe orders.", "CONFLICT");
  }
  return {
    attemptId: attemptId.data,
    account: account.data,
    session: session.data,
    paymentIntentId: intent.data,
    livemode: mode.data.livemode,
  };
}

function requestKey(orderId: string, requestId: string) {
  return `refund-${createHash("sha256")
    .update(JSON.stringify([orderId, requestId]))
    .digest("hex")}`;
}

function orderPaymentStatus(total: bigint, amount: number) {
  return total === 0n ? "paid" : total === BigInt(amount) ? "refunded" : "partially_refunded";
}

export function stripeOrderRefundOps(config: OrderRefundConfig) {
  return [
    defineOp({
      name: "tancommerceRequestStripeOrderRefund",
      method: "POST",
      access: "public",
      description:
        "Request or reconcile a full or partial Stripe refund for an authorized single-store order.",
      input: inputSchema,
      async run(input, cmsContext) {
        const staff = requireStaffRefundAccess(cmsContext);
        const data = inputSchema.parse(input);
        const requestId = data.requestId.toLowerCase();
        const requestDigest = orderRefundDigest({
          orderId: data.orderId,
          requestId,
          actor: staff.actorId,
          amount: data.amount,
          ...(data.components ? { components: data.components } : null),
          ...(data.restock ? { restock: true } : null),
          ...(data.reason ? { reason: data.reason } : null),
        });
        const providerKey = requestKey(data.orderId, requestId);
        const storage = await getCheckoutStorage();

        const claim = await storage.transaction(async (transaction) => {
          const order = await transaction.getDocument(orderCollection.name, data.orderId);
          if (!order || order.deletedAt || order.doc.published === true) {
            throw new CmsError("Order not found.", "NOT_FOUND");
          }
          await authorize(config, staff, transaction, data.orderId);
          const attemptId = idSchema.safeParse(order.doc.checkoutAttemptId);
          if (!attemptId.success) {
            throw new CmsError("Refund order payment identity is unavailable.", "CONFLICT");
          }
          const attempt = await transaction.getDocument(
            checkoutAttemptCollection.name,
            attemptId.data,
          );
          if (!attempt || attempt.deletedAt || hasMarketplaceState(attempt.doc)) {
            throw new CmsError("Use the marketplace refund workflow for this order.", "CONFLICT");
          }
          const confirmedIdentity = stripeIdentity(order.doc, attempt.doc);
          if (attempt.doc.paymentStatus !== "paid") {
            throw new CmsError("Refund order payment identity is unavailable.", "CONFLICT");
          }

          const state = readPaymentState(data.orderId, order.doc);
          await transaction.lockCollection?.(stripeOrderDisputeCollection.name);
          const lost = await readLostStripeDisputeTotal(transaction, {
            orderId: data.orderId,
            account: confirmedIdentity.account,
            livemode: confirmedIdentity.livemode,
            currency: state.currency,
          });
          const prior = state.ledger.entries.find((entry) => entry.requestId === requestId);
          if (prior) {
            if (prior.digest !== requestDigest || prior.method !== "stripe") {
              throw new CmsError(
                "The refund request ID was reused with different details.",
                "CONFLICT",
              );
            }
            if (prior.status === "recorded" || prior.status === "provider_failed") {
              return {
                terminal: prior.status === "recorded" ? ("recorded" as const) : ("failed" as const),
                duplicate: true,
                restockRequested: prior.restockRequested === true,
                amount: prior.amount,
                currency: prior.currency,
                confirmed: state.confirmed,
                reserved: state.reserved,
                paymentStatus: state.paymentStatus,
                orderAmount: state.amount,
                lost,
              };
            }
            return {
              terminal: null,
              duplicate: true,
              amount: prior.amount,
              currency: prior.currency,
              confirmed: state.confirmed,
              reserved: state.reserved,
              paymentStatus: state.paymentStatus,
              orderAmount: state.amount,
              lost,
              identity: confirmedIdentity,
              action: "inspect" as const,
            };
          }

          if (state.ledger.entries.length >= 1000) {
            throw new CmsError("The order refund history is full.", "CONFLICT");
          }
          if (data.restock && (!data.components || data.components.items.length === 0)) {
            throw new CmsError("Restock requires at least one selected order item.", "CONFLICT");
          }
          const components = data.components
            ? resolveOrderRefundComponents({
                selection: data.components,
                quote: attempt.doc.quote,
                orderItems: order.doc.items,
                orderAmount: state.amount,
                currency: state.currency,
                amount: data.amount,
                entries: state.ledger.entries,
              })
            : undefined;
          const activeEntries = state.ledger.entries.filter((entry) =>
            ["recorded", "provider_pending", "provider_unknown"].includes(entry.status),
          );
          if (
            (components && activeEntries.some((entry) => !entry.components)) ||
            (!components && activeEntries.some((entry) => entry.components))
          ) {
            throw new CmsError(
              "Refunds on this order must keep one allocation method.",
              "CONFLICT",
            );
          }
          if (
            data.amount >
            stripeRefundableBalance(state.amount, state.confirmed, state.reserved, lost)
          ) {
            throw new CmsError("Stripe refund exceeds the remaining order amount.", "CONFLICT");
          }
          const entry = orderRefundEntrySchema.parse({
            requestId,
            digest: requestDigest,
            actor: staff.actorId,
            amount: data.amount,
            currency: state.currency,
            method: "stripe",
            ...(components ? { components } : null),
            ...(data.restock ? { restockRequested: true } : null),
            ...(data.reason ? { reason: data.reason } : null),
            status: "provider_pending",
            createdAt: Date.now(),
          });
          const ledger = orderRefundLedgerSchema.parse({
            orderId: data.orderId,
            entries: [...state.ledger.entries, entry],
          });
          const revision = z.int().positive().safe().parse(order.doc._revision);
          await commitDocument(
            orderCollection.name,
            data.orderId,
            { ...order.doc, refundLedger: ledger, published: false },
            {
              actor: "tancommerce-stripe-refund",
              ctx: context,
              expectedRevision: revision,
              expectedPendingVersion: 0,
            },
          );
          return {
            terminal: null,
            duplicate: false,
            amount: data.amount,
            currency: state.currency,
            confirmed: state.confirmed,
            reserved: state.reserved + BigInt(data.amount),
            paymentStatus: state.paymentStatus,
            orderAmount: state.amount,
            lost,
            identity: confirmedIdentity,
            action: "submit" as const,
          };
        });

        if (claim.terminal) {
          const terminalResult = {
            status: claim.terminal,
            duplicate: true,
            amount: claim.amount,
            currency: claim.currency,
            refundedAmount: Number(claim.confirmed),
            remainingAmount: stripeRefundableBalance(
              claim.orderAmount,
              claim.confirmed,
              claim.reserved,
              claim.lost,
            ),
            paymentStatus: claim.paymentStatus,
            ...(claim.terminal === "recorded" && claim.restockRequested
              ? { restockStatus: "pending" as const }
              : null),
          };
          if (claim.terminal === "recorded" && claim.restockRequested) {
            const restockStatus = await completeOrderRefundRestock({
              orderId: data.orderId,
              requestId,
              actor: staff.actorId,
            });
            return {
              ...terminalResult,
              ...(restockStatus
                ? { restockStatus, ...(restockStatus === "completed" ? { restocked: true } : null) }
                : null),
            };
          }
          return terminalResult;
        }

        const providerInput = {
          checkoutAttemptId: claim.identity.attemptId,
          sessionId: claim.identity.session,
          paymentIntentId: claim.identity.paymentIntentId,
          paymentAmount: claim.orderAmount,
          amount: claim.amount,
          currency: claim.currency,
          requestKey: providerKey,
        };
        let outcome: RefundProviderOutcome;
        try {
          const stripe = createStripeCheckoutClient();
          const account = await stripe.accountId();
          outcome =
            stripe.livemode !== claim.identity.livemode || account !== claim.identity.account
              ? { status: claim.action === "submit" ? "not_started" : "unresolved" }
              : claim.action === "submit"
                ? await stripe.submitRefundOnce(providerInput)
                : await stripe.inspectRefund(providerInput);
        } catch {
          outcome = { status: claim.action === "submit" ? "not_started" : "unresolved" };
        }

        let taxQueued = false;
        const result = await storage.transaction(async (transaction) => {
          const order = await transaction.getDocument(orderCollection.name, data.orderId);
          if (!order || order.deletedAt || order.doc.published === true) {
            throw new CmsError("Order not found.", "NOT_FOUND");
          }
          await authorize(config, staff, transaction, data.orderId);
          const attempt = await transaction.getDocument(
            checkoutAttemptCollection.name,
            claim.identity.attemptId,
          );
          if (
            !attempt ||
            attempt.deletedAt ||
            hasMarketplaceState(attempt.doc) ||
            attempt.doc.paymentStatus !== "paid"
          ) {
            throw new CmsError("Refund order payment identity is unavailable.", "CONFLICT");
          }
          const identity = stripeIdentity(order.doc, attempt.doc);
          if (
            identity.account !== claim.identity.account ||
            identity.paymentIntentId !== claim.identity.paymentIntentId ||
            identity.session !== claim.identity.session ||
            identity.livemode !== claim.identity.livemode
          ) {
            throw new CmsError(
              "Refund order payment identity changed during processing.",
              "CONFLICT",
            );
          }
          const state = readPaymentState(data.orderId, order.doc);
          const lost = await readLostStripeDisputeTotal(transaction, {
            orderId: data.orderId,
            account: identity.account,
            livemode: identity.livemode,
            currency: state.currency,
          });
          const index = state.ledger.entries.findIndex((entry) => entry.requestId === requestId);
          const current = index < 0 ? null : state.ledger.entries[index];
          if (!current || current.method !== "stripe" || current.digest !== requestDigest) {
            throw new CmsError("Stripe refund attempt is unavailable.", "CONFLICT");
          }
          if (current.status === "recorded" || current.status === "provider_failed") {
            return {
              status: current.status === "recorded" ? ("recorded" as const) : ("failed" as const),
              duplicate: true,
              amount: current.amount,
              currency: current.currency,
              refundedAmount: Number(state.confirmed),
              remainingAmount: stripeRefundableBalance(
                state.amount,
                state.confirmed,
                state.reserved,
                lost,
              ),
              paymentStatus: state.paymentStatus,
            };
          }

          let nextStatus: "recorded" | "provider_pending" | "provider_unknown" | "provider_failed";
          let providerStatus:
            | "pending"
            | "requires_action"
            | "succeeded"
            | "failed"
            | "canceled"
            | undefined;
          let externalReference = current.externalReference;
          if (outcome.status === "observed") {
            providerStatus = outcome.providerStatus;
            externalReference = outcome.refundId;
            nextStatus =
              outcome.providerStatus === "succeeded"
                ? "recorded"
                : outcome.providerStatus === "failed" || outcome.providerStatus === "canceled"
                  ? "provider_failed"
                  : "provider_pending";
          } else if (outcome.status === "not_started") {
            nextStatus = "provider_failed";
          } else {
            nextStatus = "provider_unknown";
          }

          const nextEntry = orderRefundEntrySchema.parse({
            ...current,
            status: nextStatus,
            ...(nextStatus === "recorded" && outcome.status === "observed"
              ? { refundedAt: outcome.providerCreatedAt }
              : null),
            ...(nextStatus === "recorded" && current.restockRequested
              ? { restockStatus: "pending" as const }
              : null),
            ...(externalReference ? { externalReference } : null),
            ...(providerStatus ? { providerStatus } : null),
          });
          const nextEntries = [...state.ledger.entries];
          nextEntries[index] = nextEntry;
          const ledger = orderRefundLedgerSchema.parse({
            orderId: data.orderId,
            entries: nextEntries,
          });
          const confirmed = amountTotal(ledger.entries, "confirmed");
          const reserved = amountTotal(ledger.entries, "reserved");
          const paymentStatus = orderPaymentStatus(confirmed, state.amount);
          const nextOrderStatus = ["paid", "partially_refunded", "refunded"].includes(
            state.orderStatus,
          )
            ? paymentStatus
            : state.orderStatus;
          const revision = z.int().positive().safe().parse(order.doc._revision);
          await commitDocument(
            orderCollection.name,
            data.orderId,
            {
              ...order.doc,
              refundLedger: ledger,
              refundedAmount: Number(confirmed),
              paymentStatus,
              status: nextOrderStatus,
              published: false,
            },
            {
              actor: "tancommerce-stripe-refund",
              ctx: context,
              expectedRevision: revision,
              expectedPendingVersion: 0,
            },
          );

          if (
            nextStatus === "recorded" &&
            readCheckoutStripeTax(attempt.doc.stripeTaxCalculation)
          ) {
            const queued = await enqueueEvent(transaction, {
              type: stripeTaxRefundEvent,
              documentId: data.orderId,
              actor: "tancommerce-stripe-tax",
              occurredAt: new Date().toISOString(),
              payload: { orderId: data.orderId, requestId },
            });
            if (!queued) {
              throw new Error("The Stripe Tax refund outbox is unavailable.");
            }
            taxQueued = true;
          }

          return {
            status:
              nextStatus === "recorded"
                ? ("recorded" as const)
                : nextStatus === "provider_failed"
                  ? ("failed" as const)
                  : nextStatus === "provider_pending"
                    ? ("pending" as const)
                    : ("unknown" as const),
            duplicate: claim.duplicate,
            amount: current.amount,
            currency: current.currency,
            refundedAmount: Number(confirmed),
            remainingAmount: stripeRefundableBalance(state.amount, confirmed, reserved, lost),
            paymentStatus,
            ...(providerStatus ? { providerStatus } : null),
            ...(nextStatus === "recorded" && current.restockRequested
              ? { restockStatus: "pending" as const }
              : null),
          };
        });
        if (taxQueued) {
          kickDispatch();
        }
        if (result.status === "recorded" && data.restock) {
          const restockStatus = await completeOrderRefundRestock({
            orderId: data.orderId,
            requestId,
            actor: staff.actorId,
          });
          return {
            ...result,
            ...(restockStatus
              ? {
                  restockStatus,
                  ...(restockStatus === "completed" ? { restocked: true } : null),
                }
              : null),
          };
        }
        return result;
      },
    }),
  ] as const;
}

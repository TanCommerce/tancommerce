import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  checkoutAttemptCollection,
  offlinePaymentReceiptCollection,
  orderCollection,
} from "./collections/index.ts";
import {
  getCheckoutStorage,
  posCashReceiptSchema,
  readReservation,
  readStockReservations,
} from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import {
  orderRefundComponentSelectionSchema,
  orderRefundComponentsSchema,
  resolveOrderRefundComponents,
} from "./order-refund-components.ts";
import { restockOrderRefundItems } from "./order-refund-restock.ts";
import type { OrderRefundConfig } from "./types.ts";

const context = systemContext("record an externally completed offline order refund");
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
  externalReference: z.string().trim().min(1).max(256),
  reason: z.string().trim().min(1).max(500).optional(),
});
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
export const orderRefundEntrySchema = z
  .strictObject({
    requestId: z.uuid(),
    digest: z.hash("sha256"),
    actor: idSchema,
    amount: z.int().positive().safe(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    method: z.enum(["manual", "stripe", "historical"]).optional(),
    components: orderRefundComponentsSchema.optional(),
    restockRequested: z.literal(true).optional(),
    restockStatus: z.enum(["pending", "completed", "failed"]).optional(),
    restocked: z.strictObject({ actor: idSchema, at: z.int().positive().safe() }).optional(),
    externalReference: z.string().trim().min(1).max(256).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    status: z.enum(["recorded", "provider_pending", "provider_unknown", "provider_failed"]),
    providerStatus: z
      .enum(["pending", "requires_action", "succeeded", "failed", "canceled"])
      .optional(),
    createdAt: z.int().positive().safe(),
    /** Provider refund creation time, or manual-refund recording time, in epoch milliseconds. */
    refundedAt: z.int().positive().safe().optional(),
  })
  .superRefine((entry, context) => {
    if (!(
      (entry.status === "recorded" && Boolean(entry.externalReference)) ||
      (entry.status !== "recorded" && entry.method === "stripe")
    )) {
      context.addIssue({ code: "custom", message: "Refund ledger entry is inconsistent." });
    }
    if (
      entry.method === "historical" &&
      (entry.status !== "recorded" ||
        entry.refundedAt === undefined ||
        entry.components !== undefined ||
        entry.restockRequested ||
        entry.providerStatus !== undefined)
    ) {
      context.addIssue({ code: "custom", message: "Historical refund evidence is inconsistent." });
    }
    if (
      (entry.restockStatus && (!entry.restockRequested || entry.status !== "recorded")) ||
      (entry.restockStatus === "completed") !== Boolean(entry.restocked) ||
      (entry.restocked && (!entry.restockRequested || entry.status !== "recorded"))
    ) {
      context.addIssue({ code: "custom", message: "Refund restock state is inconsistent." });
    }
    if (entry.refundedAt !== undefined && entry.status !== "recorded") {
      context.addIssue({ code: "custom", message: "Refund timestamp requires a recorded refund." });
    }
  });
export const orderRefundLedgerSchema = z.strictObject({
  orderId: idSchema,
  entries: z.array(orderRefundEntrySchema).max(1000),
});
const emptyObjectSchema = z.strictObject({});

function ledgerFromDocument(orderId: string, value: unknown) {
  if (value === undefined || value === null || emptyObjectSchema.safeParse(value).success) {
    return { orderId, entries: [] } as z.infer<typeof orderRefundLedgerSchema>;
  }
  const parsed = orderRefundLedgerSchema.safeParse(value);
  if (!parsed.success || parsed.data.orderId !== orderId) {
    throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
  }
  return parsed.data;
}

export function requireStaffRefundAccess(context: CmsOpContext) {
  const { request, session, actor } = context;
  if (
    !request ||
    !["api", "human"].includes(actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    !session.permissions.includes("content.read") ||
    !session.permissions.includes("content.publish") ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes("order"))
  ) {
    throw new CmsError("Authorized staff refund access is required.", "FORBIDDEN");
  }
  const actorId = idSchema.safeParse(session.user.id);
  if (!actorId.success) {
    throw new CmsError("A staff identity is required to record refunds.", "FORBIDDEN");
  }
  return { request, session, actorId: actorId.data };
}

/** Complete restock separately so an inventory failure cannot undo a confirmed refund. */
export async function completeOrderRefundRestock(input: {
  orderId: string;
  requestId: string;
  actor: string;
}) {
  const storage = await getCheckoutStorage();
  try {
    return await storage.transaction(async (transaction) => {
      const order = await transaction.getDocument(orderCollection.name, input.orderId);
      if (!order || order.deletedAt) {
        throw new CmsError("Order refund restock is unavailable.", "CONFLICT");
      }
      const ledger = ledgerFromDocument(input.orderId, order.doc.refundLedger);
      const index = ledger.entries.findIndex((entry) => entry.requestId === input.requestId);
      const entry = index < 0 ? undefined : ledger.entries[index];
      if (!entry?.restockRequested || entry.status !== "recorded") {
        return undefined;
      }
      if (entry.restockStatus === "completed") {
        return "completed" as const;
      }
      const attemptId = idSchema.safeParse(order.doc.checkoutAttemptId);
      if (!attemptId.success) {
        throw new CmsError("Original order inventory details are unavailable.", "CONFLICT");
      }
      const attempt = await transaction.getDocument(checkoutAttemptCollection.name, attemptId.data);
      if (!attempt || attempt.deletedAt || !entry.components) {
        throw new CmsError("Original order inventory details are unavailable.", "CONFLICT");
      }
      await restockOrderRefundItems({
        transaction,
        orderItems: order.doc.items,
        completedEffects: attempt.doc.completedEffects,
        stockReservations: readStockReservations(readReservation(attempt.doc)),
        components: entry.components,
        previousRestocks: ledger.entries.flatMap((prior) =>
          prior.restockStatus === "completed" && prior.components ? [prior.components] : [],
        ),
        actor: input.actor,
      });
      const entries = [...ledger.entries];
      entries[index] = orderRefundEntrySchema.parse({
        ...entry,
        restockStatus: "completed",
        restocked: { actor: input.actor, at: Date.now() },
      });
      await commitDocument(
        orderCollection.name,
        input.orderId,
        {
          ...order.doc,
          refundLedger: orderRefundLedgerSchema.parse({ orderId: input.orderId, entries }),
          published: false,
        },
        {
          actor: input.actor,
          ctx: context,
          expectedRevision: z.int().positive().safe().parse(order.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return "completed" as const;
    });
  } catch {
    return storage.transaction(async (transaction) => {
      const order = await transaction.getDocument(orderCollection.name, input.orderId);
      if (!order || order.deletedAt) {
        return "failed" as const;
      }
      const ledger = ledgerFromDocument(input.orderId, order.doc.refundLedger);
      const index = ledger.entries.findIndex((entry) => entry.requestId === input.requestId);
      const entry = index < 0 ? undefined : ledger.entries[index];
      if (!entry?.restockRequested || entry.status !== "recorded") {
        return "failed" as const;
      }
      if (entry.restockStatus === "completed") {
        return "completed" as const;
      }
      const entries = [...ledger.entries];
      entries[index] = orderRefundEntrySchema.parse({ ...entry, restockStatus: "failed" });
      await commitDocument(
        orderCollection.name,
        input.orderId,
        {
          ...order.doc,
          refundLedger: orderRefundLedgerSchema.parse({ orderId: input.orderId, entries }),
          published: false,
        },
        {
          actor: input.actor,
          ctx: context,
          expectedRevision: z.int().positive().safe().parse(order.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return "failed" as const;
    });
  }
}

export function orderRefundDigest(value: {
  orderId: string;
  requestId: string;
  actor: string;
  amount: number;
  externalReference?: string;
  reason?: string;
  components?: unknown;
  restock?: boolean;
}) {
  const { components: inputComponents, restock, ...digestInput } = value;
  const normalizedComponents = inputComponents
    ? orderRefundComponentSelectionSchema.parse(inputComponents)
    : undefined;
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...digestInput,
        ...(restock ? { restock: true } : null),
        ...(normalizedComponents
          ? {
              components: {
                items: [...normalizedComponents.items].sort((a, b) =>
                  a.variantId.localeCompare(b.variantId),
                ),
                shipping: normalizedComponents.shipping,
                fees: [...normalizedComponents.fees].sort(),
                ...(normalizedComponents.shippingAmount !== undefined
                  ? { shippingAmount: normalizedComponents.shippingAmount }
                  : null),
                ...(normalizedComponents.feeAmounts?.length
                  ? {
                      feeAmounts: [...normalizedComponents.feeAmounts].sort((a, b) =>
                        a.id.localeCompare(b.id),
                      ),
                    }
                  : null),
              },
            }
          : null),
      }),
    )
    .digest("hex");
}

export function orderRefundOps(config: OrderRefundConfig) {
  return [
    defineOp({
      name: "tancommerceRecordManualOrderRefund",
      method: "POST",
      access: "public",
      description:
        "Record an externally completed offline refund and optionally restore tracked selected inventory after host staff authorization.",
      input: inputSchema,
      async run(input, cmsContext) {
        const staff = requireStaffRefundAccess(cmsContext);
        const data = inputSchema.parse(input);
        const requestId = data.requestId.toLowerCase();
        const storage = await getCheckoutStorage();

        const result = await storage.transaction(async (transaction) => {
          const order = await transaction.getDocument(orderCollection.name, data.orderId);
          if (!order || order.deletedAt || order.doc.published === true) {
            throw new CmsError("Order not found.", "NOT_FOUND");
          }

          let allowed: boolean;
          try {
            allowed =
              (await config.authorize({
                session: staff.session,
                request: staff.request,
                transaction,
                orderId: data.orderId,
                action: order.doc.salesChannel === "pos" ? "record_pos_cash" : "record_manual",
              })) === true;
          } catch {
            throw new CmsError("Order refund authorization is unavailable.", "INTERNAL");
          }
          if (!allowed) {
            throw new CmsError("Order not found.", "NOT_FOUND");
          }

          const checkoutAttemptId = idSchema.safeParse(order.doc.checkoutAttemptId);
          if (!checkoutAttemptId.success) {
            throw new CmsError("Refund order data is unavailable.", "CONFLICT");
          }
          const attempt = await transaction.getDocument(
            checkoutAttemptCollection.name,
            checkoutAttemptId.data,
          );
          if (!attempt || attempt.deletedAt) {
            throw new CmsError("Refund order data is unavailable.", "CONFLICT");
          }
          if (hasMarketplaceState(attempt.doc)) {
            throw new CmsError("Use the marketplace refund workflow for this order.", "CONFLICT");
          }
          if (order.doc.salesChannel === "pos") {
            const orderReceipt = posCashReceiptSchema.safeParse(order.doc.posCash);
            const attemptReceipt = posCashReceiptSchema.safeParse(attempt.doc.posCash);
            const storeId = idSchema.safeParse(order.doc.posStoreId);
            const locationId = idSchema.safeParse(order.doc.posLocationId);
            if (
              !orderReceipt.success ||
              !attemptReceipt.success ||
              !storeId.success ||
              !locationId.success ||
              checkoutAttemptId.data !== data.orderId ||
              attempt.doc.storeId !== storeId.data ||
              orderReceipt.data.locationId !== locationId.data ||
              JSON.stringify(orderReceipt.data) !== JSON.stringify(attemptReceipt.data)
            ) {
              throw new CmsError("POS cash receipt is unavailable.", "CONFLICT");
            }
            const reservation = readReservation(attempt.doc);
            if (
              reservation.reservationState !== "consumed" ||
              reservation.paymentStatus !== "paid" ||
              reservation.quote.payableAmount !== order.doc.amount ||
              reservation.quote.currency !== order.doc.currency ||
              orderReceipt.data.currency !== order.doc.currency ||
              orderReceipt.data.receivedAmount - orderReceipt.data.changeAmount !== order.doc.amount
            ) {
              throw new CmsError(
                "A verified POS cash sale is required before recording a refund.",
                "CONFLICT",
              );
            }
          } else {
            const offlineStoreKey = idSchema.safeParse(order.doc.offlineStoreKey);
            const offlinePayment = z
              .object({
                method: z.enum(["bank_transfer", "cheque", "cod"]),
                dueAmount: z.int().positive().safe(),
                currency: z.string().regex(/^[A-Z]{3}$/),
              })
              .safeParse(order.doc.offlinePayment);
            if (
              !offlineStoreKey.success ||
              !offlinePayment.success ||
              offlinePayment.data.dueAmount !== order.doc.amount ||
              offlinePayment.data.currency !== order.doc.currency
            ) {
              throw new CmsError(
                "Manual external refund recording is limited to confirmed offline-payment orders.",
                "CONFLICT",
              );
            }
            const receiptRecord = await transaction.getDocument(
              offlinePaymentReceiptCollection.name,
              data.orderId,
            );
            const receipt = z
              .object({
                orderId: idSchema,
                checkoutAttemptId: idSchema,
                method: z.enum(["bank_transfer", "cheque", "cod"]),
                outcome: z.enum(["cleared", "collected"]),
                amount: z.int().positive().safe(),
                currency: z.string().regex(/^[A-Z]{3}$/),
                actorId: idSchema,
                recordedAt: z.iso.datetime(),
                requestId: z.uuid(),
                published: z.literal(false),
              })
              .safeParse(receiptRecord?.doc);
            const expectedOutcome = offlinePayment.data.method === "cod" ? "collected" : "cleared";
            if (
              !receiptRecord ||
              receiptRecord.deletedAt ||
              !receipt.success ||
              receipt.data.orderId !== data.orderId ||
              receipt.data.checkoutAttemptId !== checkoutAttemptId.data ||
              receipt.data.method !== offlinePayment.data.method ||
              receipt.data.outcome !== expectedOutcome ||
              receipt.data.amount !== offlinePayment.data.dueAmount ||
              receipt.data.currency !== offlinePayment.data.currency
            ) {
              throw new CmsError("A paid order is required before recording a refund.", "CONFLICT");
            }
          }

          const amount = z.int().positive().safe().safeParse(order.doc.amount);
          const currency = z
            .string()
            .regex(/^[A-Z]{3}$/)
            .safeParse(order.doc.currency);
          const paymentStatus = paymentStatusSchema.safeParse(order.doc.paymentStatus);
          const orderStatus = orderStatusSchema.safeParse(order.doc.status);
          if (
            !amount.success ||
            !currency.success ||
            !paymentStatus.success ||
            !orderStatus.success
          ) {
            throw new CmsError("Refund order data is unavailable.", "CONFLICT");
          }

          const storedLedger = order.doc.refundLedger;
          const ledger =
            storedLedger === undefined ||
            storedLedger === null ||
            emptyObjectSchema.safeParse(storedLedger).success
              ? { orderId: data.orderId, entries: [] }
              : orderRefundLedgerSchema.safeParse(storedLedger).success
                ? orderRefundLedgerSchema.parse(storedLedger)
                : null;
          if (!ledger || ledger.orderId !== data.orderId) {
            throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
          }

          const digestValue = orderRefundDigest({
            orderId: data.orderId,
            requestId,
            actor: staff.actorId,
            amount: data.amount,
            externalReference: data.externalReference,
            ...(data.reason ? { reason: data.reason } : null),
            ...(data.components ? { components: data.components } : null),
            ...(data.restock ? { restock: true } : null),
          });

          const total = ledger.entries
            .filter((entry) => entry.status === "recorded")
            .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
          const reserved = ledger.entries
            .filter(
              (entry) => entry.status === "provider_pending" || entry.status === "provider_unknown",
            )
            .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
          const storedRefundedAmount =
            order.doc.refundedAmount === undefined || order.doc.refundedAmount === null
              ? { success: true as const, data: 0 }
              : z.int().nonnegative().safe().safeParse(order.doc.refundedAmount);
          const expectedPaymentStatus =
            total === 0n
              ? "paid"
              : total === BigInt(amount.data)
                ? "refunded"
                : "partially_refunded";
          if (
            total + reserved > BigInt(amount.data) ||
            total + reserved > BigInt(Number.MAX_SAFE_INTEGER) ||
            ledger.entries.some((entry) => entry.currency !== currency.data) ||
            !storedRefundedAmount.success ||
            storedRefundedAmount.data !== Number(total) ||
            paymentStatus.data !== expectedPaymentStatus
          ) {
            throw new CmsError(
              "Refund ledger and order payment state are inconsistent.",
              "CONFLICT",
            );
          }

          const prior = ledger.entries.find((entry) => entry.requestId === requestId);
          if (prior) {
            if (prior.digest !== digestValue) {
              throw new CmsError(
                "The refund request ID was reused with different details.",
                "CONFLICT",
              );
            }
            const refundedAmount = Number(total);
            return {
              status: "recorded" as const,
              duplicate: true,
              amount: prior.amount,
              currency: prior.currency,
              refundedAmount,
              remainingAmount: amount.data - refundedAmount - Number(reserved),
              paymentStatus: paymentStatus.data,
              ...(prior.restocked ? { restocked: true } : null),
            };
          }

          if (ledger.entries.some((entry) => entry.externalReference === data.externalReference)) {
            throw new CmsError("This external refund reference is already recorded.", "CONFLICT");
          }

          if (data.restock && (!data.components || data.components.items.length === 0)) {
            throw new CmsError("Restock requires at least one selected order item.", "CONFLICT");
          }
          const components = data.components
            ? resolveOrderRefundComponents({
                selection: data.components,
                quote: attempt.doc.quote,
                orderItems: order.doc.items,
                orderAmount: amount.data,
                currency: currency.data,
                amount: data.amount,
                entries: ledger.entries,
              })
            : undefined;
          const activeEntries = ledger.entries.filter((entry) =>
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
          if (ledger.entries.length >= 1000) {
            throw new CmsError("The order refund history is full.", "CONFLICT");
          }

          const nextTotal = total + reserved + BigInt(data.amount);
          if (nextTotal > BigInt(amount.data)) {
            throw new CmsError("Manual refund exceeds the remaining order amount.", "CONFLICT");
          }
          if (nextTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new CmsError("Refund totals exceed supported bounds.", "CONFLICT");
          }
          const confirmedAfterRefund = total + BigInt(data.amount);
          const refundedAmount = Number(confirmedAfterRefund);
          const nextPaymentStatus =
            confirmedAfterRefund === BigInt(amount.data) ? "refunded" : "partially_refunded";
          const nextOrderStatus = ["paid", "partially_refunded", "refunded"].includes(
            orderStatus.data,
          )
            ? nextPaymentStatus
            : orderStatus.data;
          const refundedAt = Date.now();
          const entry = orderRefundEntrySchema.parse({
            requestId,
            digest: digestValue,
            actor: staff.actorId,
            amount: data.amount,
            currency: currency.data,
            method: "manual",
            ...(components ? { components } : null),
            ...(data.restock
              ? { restockRequested: true, restockStatus: "pending" as const }
              : null),
            externalReference: data.externalReference,
            ...(data.reason ? { reason: data.reason } : null),
            status: "recorded",
            createdAt: refundedAt,
            refundedAt,
          });
          const nextLedger = orderRefundLedgerSchema.parse({
            orderId: data.orderId,
            entries: [...ledger.entries, entry],
          });
          const revision = z.int().positive().safe().parse(order.doc._revision);

          await commitDocument(
            orderCollection.name,
            data.orderId,
            {
              ...order.doc,
              refundedAmount,
              refundLedger: nextLedger,
              paymentStatus: nextPaymentStatus,
              status: nextOrderStatus,
              published: false,
            },
            {
              actor: "tancommerce-order-refund",
              ctx: context,
              expectedRevision: revision,
              expectedPendingVersion: 0,
            },
          );

          return {
            status: "recorded" as const,
            duplicate: false,
            amount: data.amount,
            currency: currency.data,
            refundedAmount,
            remainingAmount: amount.data - refundedAmount - Number(reserved),
            paymentStatus: nextPaymentStatus,
          };
        });
        if (data.restock && result.status === "recorded") {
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

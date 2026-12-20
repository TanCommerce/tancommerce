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
import { getCheckoutStorage } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import {
  orderRefundComponentSelectionSchema,
  orderRefundComponentsSchema,
  resolveOrderRefundComponents,
} from "./order-refund-components.ts";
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
    method: z.enum(["manual", "stripe"]).optional(),
    components: orderRefundComponentsSchema.optional(),
    externalReference: z.string().trim().min(1).max(256).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    status: z.enum(["recorded", "provider_pending", "provider_unknown", "provider_failed"]),
    providerStatus: z
      .enum(["pending", "requires_action", "succeeded", "failed", "canceled"])
      .optional(),
    createdAt: z.int().positive().safe(),
  })
  .refine(
    (entry) =>
      (entry.status === "recorded" && Boolean(entry.externalReference)) ||
      (entry.status !== "recorded" && entry.method === "stripe"),
    "Refund ledger entry is inconsistent.",
  );
export const orderRefundLedgerSchema = z.strictObject({
  orderId: idSchema,
  entries: z.array(orderRefundEntrySchema).max(1000),
});
const emptyObjectSchema = z.strictObject({});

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

export function orderRefundDigest(value: {
  orderId: string;
  requestId: string;
  actor: string;
  amount: number;
  externalReference?: string;
  reason?: string;
  components?: unknown;
}) {
  const normalizedComponents = value.components
    ? orderRefundComponentSelectionSchema.parse(value.components)
    : undefined;
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...value,
        ...(normalizedComponents
          ? {
              components: {
                items: [...normalizedComponents.items].sort((a, b) =>
                  a.variantId.localeCompare(b.variantId),
                ),
                shipping: normalizedComponents.shipping,
                fees: [...normalizedComponents.fees].sort(),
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
        "Record an offline refund already completed outside TanCommerce after host staff authorization.",
      input: inputSchema,
      async run(input, cmsContext) {
        const staff = requireStaffRefundAccess(cmsContext);
        const data = inputSchema.parse(input);
        const requestId = data.requestId.toLowerCase();
        const storage = await getCheckoutStorage();

        return storage.transaction(async (transaction) => {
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
                action: "record_manual",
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
            };
          }

          if (ledger.entries.some((entry) => entry.externalReference === data.externalReference)) {
            throw new CmsError("This external refund reference is already recorded.", "CONFLICT");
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
          const entry = orderRefundEntrySchema.parse({
            requestId,
            digest: digestValue,
            actor: staff.actorId,
            amount: data.amount,
            currency: currency.data,
            method: "manual",
            ...(components ? { components } : null),
            externalReference: data.externalReference,
            ...(data.reason ? { reason: data.reason } : null),
            status: "recorded",
            createdAt: Date.now(),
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
      },
    }),
  ] as const;
}

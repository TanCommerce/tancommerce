import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { reverseStripeTaxTransaction } from "./payment-provider/stripe-tax-reversal.ts";
import { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

export const stripeTaxRefundEvent = "tancommerce.stripe-tax.refund-recorded";
const payloadSchema = z.object({
  orderId: z.string().min(1).max(256),
  requestId: z.uuid(),
});
const orderSchema = z.object({
  checkoutAttemptId: z.string().min(1).max(256),
  amount: z.int().positive(),
  currency: z.string(),
  stripePaymentIntentId: z.string().min(1),
  refundLedger: orderRefundLedgerSchema,
});
const originalTransaction = z.object({
  status: z.literal("recorded"),
  transactionId: z.string().min(1),
});
const reversalResults = z.record(
  z.uuid(),
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("reversed"),
      transactionId: z.string().min(1),
      reference: z.string().min(1),
    }),
    z.object({ status: z.literal("reconciliation_required"), reference: z.string().min(1) }),
    z.object({ status: z.literal("allocation_required") }),
  ]),
);
const attempts = checkoutAttemptCollection.name;

export async function deliverStripeTaxRefund(payload: unknown) {
  const { orderId, requestId } = payloadSchema.parse(payload);
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(orderCollection.name, orderId);
  if (!row || row.deletedAt || row.doc.published) {
    return;
  }
  const order = orderSchema.parse(row.doc);
  const refund = order.refundLedger.entries.find((entry) => entry.requestId === requestId);
  if (
    order.refundLedger.orderId !== orderId ||
    refund?.method !== "stripe" ||
    refund.status !== "recorded" ||
    refund.providerStatus !== "succeeded" ||
    !refund.externalReference ||
    refund.currency !== order.currency
  ) {
    return;
  }
  const attempt = await storage.getDocument(attempts, order.checkoutAttemptId);
  if (!attempt || attempt.deletedAt) {
    return;
  }
  const tax = readCheckoutStripeTax(attempt.doc.stripeTaxCalculation);
  const saved = reversalResults.parse(attempt.doc.stripeTaxReversals ?? {});
  if (!tax || (saved[requestId] && saved[requestId].status !== "allocation_required")) {
    return;
  }
  if (
    attempt.doc.paymentStatus !== "paid" ||
    attempt.doc.stripeAccountId !== tax.account ||
    tax.currency !== order.currency ||
    tax.amountTotal !== order.amount
  ) {
    throw new Error("The verified refund does not match its Stripe Tax order.");
  }
  const original = originalTransaction.safeParse(attempt.doc.stripeTaxTransaction).data;
  if (!original) {
    throw new Error("The original Stripe Tax transaction is not available yet.");
  }

  const result =
    refund.components?.fees.length && refund.amount < order.amount
      ? { status: "allocation_required" as const }
      : await reverseStripeTaxTransaction({
          secretKey: process.env.STRIPE_SECRET_KEY ?? "",
          account: tax.account,
          environment: tax.environment,
          currency: tax.currency,
          orderReference: order.checkoutAttemptId,
          transactionId: original.transactionId,
          paymentIntentId: order.stripePaymentIntentId,
          refundId: refund.externalReference,
          paidAmount: order.amount,
          refundAmount: refund.amount,
          ...(refund.components && refund.amount < order.amount
            ? {
                components: {
                  items: refund.components.items.map(({ variantId, amount, taxAmount }) => ({
                    variantId,
                    amount,
                    taxAmount,
                  })),
                  ...(refund.components.shipping
                    ? {
                        shipping: {
                          amount: refund.components.shipping.amount,
                          taxAmount: refund.components.shipping.taxAmount,
                        },
                      }
                    : null),
                },
              }
            : null),
        });
  if (result.status === "unavailable") {
    throw new Error("The Stripe Tax refund reversal is unavailable.");
  }

  await storage.transaction(async (tx) => {
    const current = await tx.getDocument(attempts, order.checkoutAttemptId);
    if (
      !current ||
      current.deletedAt ||
      originalTransaction.safeParse(current.doc.stripeTaxTransaction).data?.transactionId !==
        original.transactionId
    ) {
      throw new Error("The original Stripe Tax transaction changed during refund recording.");
    }
    const decisions = reversalResults.parse(current.doc.stripeTaxReversals ?? {});
    const previous = decisions[requestId];
    if (
      previous &&
      (previous.status === "reversed" ||
        (previous.status === "reconciliation_required" && result.status !== "reversed"))
    ) {
      return;
    }
    await putTransactionalDocument({
      tx,
      collection: attempts,
      id: current.id,
      title: current.id,
      existing: current,
      expectedRevision: z.int().positive().parse(current.doc._revision),
      document: { ...current.doc, stripeTaxReversals: { ...decisions, [requestId]: result } },
    });
  });
}

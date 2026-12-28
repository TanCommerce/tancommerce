import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { recordStripeTaxTransaction } from "./payment-provider/stripe-tax-transaction.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

export const stripeTaxSettlementEvent = "tancommerce.stripe-tax.payment-captured";
const attempts = checkoutAttemptCollection.name;
const orders = orderCollection.name;
const scope = z.object({
  account: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  environment: z.enum(["test", "live"]),
});
const evidence = scope.extend({
  calculationId: z.string().regex(/^taxcalc_[a-zA-Z0-9]+$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountTotal: z.int().positive(),
  tax: z.int().nonnegative(),
  expiresAt: z.int().positive().optional(),
});
const eventPayload = z.object({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) });
const disposition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("recorded"),
    transactionId: z.string().min(1),
    reference: z.string().min(1),
  }),
  z.object({ status: z.literal("reconciliation_required"), reference: z.string().min(1) }),
]);

/** Read private calculation evidence from the confirmed attempt. */
export function readCheckoutStripeTax(value: unknown) {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "object" && Object.keys(value).length === 0)
  ) {
    return null;
  }
  return evidence.parse(value);
}

export async function deliverStripeTaxSettlement(payload: unknown) {
  const { checkoutId } = eventPayload.parse(payload);
  const storage = await getCheckoutStorage();
  const attempt = await storage.getDocument(attempts, checkoutId);
  if (
    !attempt ||
    attempt.deletedAt ||
    disposition.safeParse(attempt.doc.stripeTaxTransaction).success
  ) {
    return;
  }
  const calculated = readCheckoutStripeTax(attempt.doc.stripeTaxCalculation);
  if (!calculated) {
    return;
  }
  const order = await storage.getDocument(orders, checkoutId);
  const reservation = readReservation(attempt.doc);
  const paidStatus = z.enum(["paid", "partially_refunded", "refunded"]);
  if (
    !order ||
    order.deletedAt ||
    order.doc.checkoutAttemptId !== checkoutId ||
    reservation.paymentStatus !== "paid" ||
    !paidStatus.safeParse(order.doc.paymentStatus).success ||
    typeof order.doc.stripePaymentIntentId !== "string" ||
    attempt.doc.stripeAccountId !== calculated.account ||
    reservation.quote.currency !== calculated.currency ||
    reservation.quote.payableAmount !== calculated.amountTotal ||
    reservation.quote.adjustments?.tax !== calculated.tax ||
    order.doc.currency !== calculated.currency ||
    order.doc.amount !== calculated.amountTotal
  ) {
    throw new Error("The verified Stripe payment does not match its tax calculation.");
  }

  const result = await recordStripeTaxTransaction({
    secretKey: process.env.STRIPE_SECRET_KEY ?? "",
    calculationId: calculated.calculationId,
    account: calculated.account,
    environment: calculated.environment,
    currency: calculated.currency,
    paidAmount: calculated.amountTotal,
    tax: calculated.tax,
    orderReference: checkoutId,
  });
  if (result.status === "unavailable") {
    throw new Error("Stripe Tax recording is unavailable.");
  }

  await storage.transaction(async (tx) => {
    const current = await tx.getDocument(attempts, checkoutId);
    if (
      !current ||
      current.deletedAt ||
      JSON.stringify(readCheckoutStripeTax(current.doc.stripeTaxCalculation)) !==
        JSON.stringify(calculated)
    ) {
      throw new Error("The Stripe Tax checkout evidence changed before recording.");
    }
    const previous = disposition.safeParse(current.doc.stripeTaxTransaction).data;
    if (previous?.status === "recorded" || (previous && result.status !== "recorded")) {
      return;
    }
    await putTransactionalDocument({
      tx,
      collection: attempts,
      id: checkoutId,
      title: checkoutId,
      existing: current,
      expectedRevision: z.int().positive().parse(current.doc._revision),
      document: { ...current.doc, stripeTaxTransaction: result },
    });
  });
}

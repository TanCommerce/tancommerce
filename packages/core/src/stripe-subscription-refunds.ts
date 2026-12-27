import type Stripe from "stripe";

type RefundStripe = Pick<Stripe, "refunds" | "invoicePayments">;

function stripeObjectId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

/** A payment shared by multiple invoices cannot be attributed to one invoice. */
async function uniquePaidInvoice(stripe: RefundStripe, intentId: string, livemode: boolean) {
  const page = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: intentId },
    status: "paid",
    limit: 2,
  });
  const payment = page.data[0];
  if (
    page.has_more ||
    page.data.length !== 1 ||
    !payment ||
    payment.livemode !== livemode ||
    payment.status !== "paid" ||
    stripeObjectId(payment.payment.payment_intent) !== intentId
  ) {
    return null;
  }
  return payment;
}

export async function findStripeRefundInvoice(
  stripe: RefundStripe,
  refundId: string,
  livemode: boolean,
) {
  const refund = await stripe.refunds.retrieve(refundId);
  const intentId = stripeObjectId(refund.payment_intent);
  if (refund.id !== refundId || !intentId) {
    return null;
  }
  const payment = await uniquePaidInvoice(stripe, intentId, livemode);
  return stripeObjectId(payment?.invoice) ?? null;
}

export async function readStripeInvoiceRefundTotal(stripe: RefundStripe, invoice: Stripe.Invoice) {
  const payments = await stripe.invoicePayments.list({
    invoice: invoice.id,
    status: "paid",
    limit: 100,
  });
  if (payments.has_more) {
    return undefined;
  }
  const intents = new Set<string>();
  let total = 0;
  for (const payment of payments.data) {
    const intent = stripeObjectId(payment.payment.payment_intent);
    const paid = payment.amount_paid;
    if (
      !intent ||
      intents.has(intent) ||
      payment.status !== "paid" ||
      payment.livemode !== invoice.livemode ||
      payment.currency !== invoice.currency ||
      stripeObjectId(payment.invoice) !== invoice.id ||
      paid === null ||
      !Number.isSafeInteger(paid) ||
      paid < 0
    ) {
      return undefined;
    }
    const linked = await uniquePaidInvoice(stripe, intent, invoice.livemode);
    if (linked?.id !== payment.id) {
      return undefined;
    }
    intents.add(intent);
    let refunded = 0;
    const seen = new Set<string>();
    for await (const refund of stripe.refunds.list({ payment_intent: intent, limit: 100 })) {
      if (seen.has(refund.id)) {
        continue;
      }
      seen.add(refund.id);
      if (
        stripeObjectId(refund.payment_intent) !== intent ||
        refund.currency !== invoice.currency ||
        !Number.isSafeInteger(refund.amount) ||
        refund.amount <= 0
      ) {
        return undefined;
      }
      if (refund.status === "succeeded") {
        refunded += refund.amount;
      }
    }
    if (!Number.isSafeInteger(refunded) || refunded > paid) {
      return undefined;
    }
    total += refunded;
  }
  return Number.isSafeInteger(total) && total <= invoice.amount_paid ? total : undefined;
}

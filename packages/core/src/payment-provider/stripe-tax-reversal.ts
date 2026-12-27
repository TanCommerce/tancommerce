import { createHash } from "node:crypto";
import { z } from "zod";
import { scopedStripeTaxClient } from "./stripe-tax-calculation.ts";
import { stripeTaxOrderReference, stripeTaxTransactionSchema } from "./stripe-tax-transaction.ts";

const inputSchema = z.strictObject({
  account: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  environment: z.enum(["test", "live"]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  orderReference: z.string().trim().min(1).max(256),
  transactionId: stripeTaxTransactionSchema.shape.id,
  paymentIntentId: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
  refundId: z.string().regex(/^re_[a-zA-Z0-9]+$/),
  paidAmount: z.int().positive(),
  refundAmount: z.int().positive(),
});

const reversalSchema = stripeTaxTransactionSchema.extend({
  type: z.literal("reversal"),
  reversal: z.object({ original_transaction: stripeTaxTransactionSchema.shape.id }),
});

export type StripeTaxReversalInput = z.input<typeof inputSchema> & { secretKey: string };
export type StripeTaxReversalResult =
  | { status: "unavailable" }
  | { status: "reconciliation_required"; reference: string }
  | { status: "reversed"; transactionId: string; reference: string };

/** Reverse tax for a Stripe refund already bound to a recorded order by the host. */
export async function reverseStripeTaxTransaction(
  input: StripeTaxReversalInput,
): Promise<StripeTaxReversalResult> {
  const { secretKey, ...details } = input;
  const parsed = inputSchema.safeParse(details);
  if (!parsed.success || parsed.data.refundAmount > parsed.data.paidAmount) {
    return { status: "unavailable" };
  }
  const {
    account,
    environment,
    currency,
    orderReference,
    transactionId,
    paymentIntentId,
    refundId,
    paidAmount,
    refundAmount,
  } = parsed.data;
  const originalReference = stripeTaxOrderReference(account, environment, orderReference);
  const reference =
    "tancommerce-tax-refund-" +
    createHash("sha256")
      .update(JSON.stringify([originalReference, refundId]))
      .digest("hex");
  const livemode = environment === "live";
  const code = currency.toLowerCase();
  let submitted = false;
  try {
    const stripe = await scopedStripeTaxClient(secretKey, { account, environment });
    if (!stripe) {
      return { status: "unavailable" };
    }
    const [payment, refund, rawTransaction] = await Promise.all([
      stripe.paymentIntents.retrieve(paymentIntentId),
      stripe.refunds.retrieve(refundId),
      stripe.tax.transactions.retrieve(transactionId),
    ]);
    const transaction = stripeTaxTransactionSchema.safeParse(rawTransaction);
    if (
      payment.object !== "payment_intent" ||
      payment.id !== paymentIntentId ||
      payment.status !== "succeeded" ||
      payment.livemode !== livemode ||
      payment.currency !== code ||
      payment.amount_received !== paidAmount ||
      refund.object !== "refund" ||
      refund.id !== refundId ||
      refund.status !== "succeeded" ||
      refund.payment_intent !== paymentIntentId ||
      refund.currency !== code ||
      refund.amount !== refundAmount ||
      !transaction.success ||
      transaction.data.id !== transactionId ||
      transaction.data.livemode !== livemode ||
      transaction.data.currency !== code ||
      transaction.data.reference !== originalReference
    ) {
      return { status: "unavailable" };
    }

    submitted = true;
    const response = reversalSchema.safeParse(
      await stripe.tax.transactions.createReversal(
        {
          original_transaction: transactionId,
          reference,
          ...(refundAmount === paidAmount
            ? { mode: "full" as const }
            : { mode: "partial" as const, flat_amount: -refundAmount }),
        },
        { idempotencyKey: reference },
      ),
    );
    if (
      !response.success ||
      response.data.reference !== reference ||
      response.data.livemode !== livemode ||
      response.data.currency !== code ||
      response.data.reversal.original_transaction !== transactionId
    ) {
      return { status: "reconciliation_required", reference };
    }
    return { status: "reversed", transactionId: response.data.id, reference };
  } catch {
    return submitted ? { status: "reconciliation_required", reference } : { status: "unavailable" };
  }
}

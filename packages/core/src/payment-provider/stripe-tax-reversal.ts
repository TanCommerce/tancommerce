import type Stripe from "stripe";
import { createHash } from "node:crypto";
import { z } from "zod";
import { scopedStripeTaxClient } from "./stripe-tax-calculation.ts";
import { stripeTaxOrderReference, stripeTaxTransactionSchema } from "./stripe-tax-transaction.ts";

const componentAmount = z.strictObject({
  amount: z.int().positive(),
  taxAmount: z.int().nonnegative(),
});
const reversalComponents = z.strictObject({
  items: z.array(componentAmount.extend({ variantId: z.string().min(1).max(256) })).max(100),
  shipping: componentAmount.optional(),
});
const originalAmount = z.object({
  amount: z.int().nonnegative(),
  amount_tax: z.int().nonnegative(),
  tax_behavior: z.literal("exclusive"),
});
const originalLines = z.object({
  object: z.literal("list"),
  has_more: z.literal(false),
  data: z
    .array(
      originalAmount.extend({
        id: z.string().regex(/^tax_li_[a-zA-Z0-9]+$/),
        object: z.literal("tax.transaction_line_item"),
        type: z.literal("transaction"),
        livemode: z.boolean(),
        reference: z.string(),
      }),
    )
    .max(100),
});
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
  components: reversalComponents.optional(),
});

const reversalSchema = stripeTaxTransactionSchema.extend({
  type: z.literal("reversal"),
  reversal: z.object({ original_transaction: stripeTaxTransactionSchema.shape.id }),
});

export type StripeTaxReversalInput = z.input<typeof inputSchema> & { secretKey: string };
export type StripeTaxReversalResult =
  | { status: "unavailable" | "allocation_required" }
  | { status: "reconciliation_required"; reference: string }
  | { status: "reversed"; transactionId: string; reference: string };

async function componentReversal(
  stripe: Stripe,
  original: Stripe.Tax.Transaction,
  components: z.infer<typeof reversalComponents>,
  refundAmount: number,
) {
  const amounts = [...components.items, ...(components.shipping ? [components.shipping] : [])];
  if (
    amounts.some((row) => row.taxAmount > row.amount) ||
    amounts.reduce((sum, row) => sum + BigInt(row.amount), 0n) !== BigInt(refundAmount) ||
    new Set(components.items.map((row) => row.variantId)).size !== components.items.length
  ) {
    return null;
  }
  const shipping = components.shipping;
  const originalShipping = originalAmount.safeParse(original.shipping_cost).data;
  if (
    shipping &&
    (!originalShipping ||
      shipping.amount - shipping.taxAmount > originalShipping.amount ||
      shipping.taxAmount > originalShipping.amount_tax)
  ) {
    return null;
  }
  const lines: Array<Stripe.Tax.TransactionCreateReversalParams.LineItem> = [];
  if (components.items.length > 0) {
    const fetched = originalLines.safeParse(
      await stripe.tax.transactions.listLineItems(original.id, { limit: 100 }),
    );
    if (
      !fetched.success ||
      fetched.data.data.some((row) => row.livemode !== original.livemode) ||
      new Set(fetched.data.data.map((row) => row.reference)).size !== fetched.data.data.length
    ) {
      return null;
    }
    const originals = new Map(fetched.data.data.map((row) => [row.reference, row]));
    for (const item of components.items) {
      const source = originals.get(item.variantId);
      const net = item.amount - item.taxAmount;
      if (!source || net > source.amount || item.taxAmount > source.amount_tax) {
        return null;
      }
      lines.push({
        original_line_item: source.id,
        reference: item.variantId,
        amount: -net,
        amount_tax: -item.taxAmount,
      });
    }
  }
  return {
    ...(lines.length ? { line_items: lines } : null),
    ...(shipping
      ? {
          shipping_cost: {
            amount: shipping.taxAmount - shipping.amount,
            amount_tax: -shipping.taxAmount,
          },
        }
      : null),
  };
}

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
    components,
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

    const full = refundAmount === paidAmount;
    const allocation =
      !full && components
        ? await componentReversal(stripe, rawTransaction, components, refundAmount)
        : undefined;
    if (allocation === null) {
      return { status: "allocation_required" };
    }
    submitted = true;
    const response = reversalSchema.safeParse(
      await stripe.tax.transactions.createReversal(
        {
          original_transaction: transactionId,
          reference,
          ...(full
            ? { mode: "full" as const }
            : { mode: "partial" as const, ...(allocation ?? { flat_amount: -refundAmount }) }),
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

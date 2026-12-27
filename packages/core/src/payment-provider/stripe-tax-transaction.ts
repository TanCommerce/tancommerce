import { createHash } from "node:crypto";
import { z } from "zod";
import { scopedStripeTaxClient, stripeTaxCalculationSchema } from "./stripe-tax-calculation.ts";

const transactionInput = z.strictObject({
  account: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  environment: z.enum(["test", "live"]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  calculationId: stripeTaxCalculationSchema.shape.id,
  orderReference: z.string().trim().min(1).max(256),
  paidAmount: z.int().positive().safe(),
  tax: z.int().nonnegative().safe(),
});

export const stripeTaxTransactionSchema = z.object({
  id: z.string().regex(/^tax_[a-zA-Z0-9]+$/),
  object: z.literal("tax.transaction"),
  livemode: z.boolean(),
  currency: z.string().regex(/^[a-z]{3}$/),
  type: z.literal("transaction"),
  reference: z.string(),
});

export type StripeTaxTransactionInput = z.input<typeof transactionInput> & { secretKey: string };
export type StripeTaxTransactionResult =
  | { status: "unavailable" }
  | { status: "reconciliation_required"; reference: string }
  | { status: "recorded"; transactionId: string; reference: string };

export function stripeTaxOrderReference(
  account: string,
  environment: "test" | "live",
  orderReference: string,
) {
  return (
    "tancommerce-tax-" +
    createHash("sha256")
      .update(JSON.stringify([account, environment, orderReference]))
      .digest("hex")
  );
}

/** Record tax only after the host has verified payment and persisted the confirmed calculation. */
export async function recordStripeTaxTransaction(
  input: StripeTaxTransactionInput,
): Promise<StripeTaxTransactionResult> {
  const { secretKey, ...details } = input;
  const parsed = transactionInput.safeParse(details);
  if (!parsed.success) {
    return { status: "unavailable" };
  }
  const { account, environment, currency, calculationId, orderReference, paidAmount, tax } =
    parsed.data;
  const reference = stripeTaxOrderReference(account, environment, orderReference);
  let submitted = false;
  try {
    const stripe = await scopedStripeTaxClient(secretKey, { account, environment });
    if (!stripe) {
      return { status: "unavailable" };
    }
    const calculation = stripeTaxCalculationSchema.safeParse(
      await stripe.tax.calculations.retrieve(calculationId),
    );
    const live = environment === "live";
    const code = currency.toLowerCase();
    if (
      !calculation.success ||
      calculation.data.id !== calculationId ||
      calculation.data.livemode !== live ||
      calculation.data.currency !== code ||
      calculation.data.amount_total !== paidAmount ||
      calculation.data.tax_amount_exclusive !== tax ||
      calculation.data.expires_at <= Math.floor(Date.now() / 1000)
    ) {
      return { status: "unavailable" };
    }
    submitted = true;
    const response = stripeTaxTransactionSchema.safeParse(
      await stripe.tax.transactions.createFromCalculation(
        { calculation: calculationId, reference },
        { idempotencyKey: reference },
      ),
    );
    if (
      !response.success ||
      response.data.livemode !== live ||
      response.data.currency !== code ||
      response.data.reference !== reference
    ) {
      return { status: "reconciliation_required", reference };
    }
    return { status: "recorded", transactionId: response.data.id, reference };
  } catch {
    return submitted ? { status: "reconciliation_required", reference } : { status: "unavailable" };
  }
}

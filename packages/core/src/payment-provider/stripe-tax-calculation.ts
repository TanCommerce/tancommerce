import Stripe from "stripe";
import { z } from "zod";

const amount = z.int().nonnegative().safe();
const taxCode = z.string().regex(/^txcd_[0-9]+$/);
const account = z.string().regex(/^acct_[a-zA-Z0-9]+$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const taxInputSchema = z.strictObject({
  account,
  environment: z.enum(["test", "live"]),
  currency,
  addressSource: z.enum(["billing", "shipping"]),
  address: z.strictObject({
    country: z.string().regex(/^[A-Z]{2}$/),
    region: z.string().trim().min(1).max(128).optional(),
    postcode: z.string().trim().min(1).max(32).optional(),
    city: z.string().trim().min(1).max(128).optional(),
    line1: z.string().trim().min(1).max(256).optional(),
    line2: z.string().trim().min(1).max(256).optional(),
  }),
  lines: z
    .array(
      z.strictObject({
        reference: z.string().trim().min(1).max(200),
        amount,
        taxCode: taxCode.optional(),
      }),
    )
    .min(1)
    .max(100),
  shipping: z.strictObject({ amount, taxCode: taxCode.optional() }).optional(),
});

export const stripeTaxCalculationSchema = z.object({
  id: z.string().regex(/^taxcalc_[a-zA-Z0-9]+$/),
  object: z.literal("tax.calculation"),
  livemode: z.boolean(),
  currency: z.string().regex(/^[a-z]{3}$/),
  amount_total: amount,
  tax_amount_exclusive: amount,
  tax_amount_inclusive: z.literal(0),
  expires_at: z.int().positive(),
  tax_breakdown: z
    .array(
      z.object({
        amount,
        inclusive: z.literal(false),
        taxability_reason: z.string().min(1).max(100),
      }),
    )
    .max(100),
});

export type StripeTaxCalculationInput = z.input<typeof taxInputSchema> & { secretKey: string };

export type StripeTaxCalculationResult =
  | { status: "unavailable" }
  | {
      status: "calculated";
      calculationId: string;
      account: string;
      environment: "test" | "live";
      currency: string;
      amountBeforeTax: number;
      tax: number;
      amountTotal: number;
      expiresAt: number;
      taxabilityReasons: Array<string>;
    };

export async function scopedStripeTaxClient(
  secretKey: string,
  scope: {
    account: string;
    environment: "test" | "live";
  },
) {
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(secretKey)?.[1];
  if (mode !== scope.environment) {
    return null;
  }
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  const platform = await stripe.accounts.retrieveCurrent();
  return platform.object === "account" && platform.id === scope.account ? stripe : null;
}

/** Calculate exclusive tax from trusted, already-discounted amounts in currency minor units. */
export async function calculateStripeTax(
  input: StripeTaxCalculationInput,
): Promise<StripeTaxCalculationResult> {
  const { secretKey, ...request } = input;
  const parsed = taxInputSchema.safeParse(request);
  if (!parsed.success) {
    return { status: "unavailable" };
  }
  const {
    account: accountId,
    environment,
    currency: code,
    addressSource,
    address,
    lines,
    shipping,
  } = parsed.data;
  const references = new Set(lines.map(({ reference }) => reference));
  const amountBeforeTax = lines.reduce((total, line) => total + line.amount, shipping?.amount ?? 0);
  if (references.size !== lines.length || !Number.isSafeInteger(amountBeforeTax)) {
    return { status: "unavailable" };
  }

  try {
    const stripe = await scopedStripeTaxClient(secretKey, { account: accountId, environment });
    if (!stripe) {
      return { status: "unavailable" };
    }
    const result = stripeTaxCalculationSchema.safeParse(
      await stripe.tax.calculations.create({
        currency: code.toLowerCase(),
        customer_details: {
          address_source: addressSource,
          address: {
            country: address.country,
            state: address.region,
            postal_code: address.postcode,
            city: address.city,
            line1: address.line1,
            line2: address.line2,
          },
        },
        line_items: lines.map((line) => ({
          amount: line.amount,
          reference: line.reference,
          tax_behavior: "exclusive",
          tax_code: line.taxCode,
        })),
        shipping_cost: shipping
          ? {
              amount: shipping.amount,
              tax_behavior: "exclusive",
              tax_code: shipping.taxCode,
            }
          : undefined,
      }),
    );
    if (!result.success) {
      return { status: "unavailable" };
    }
    const calculation = result.data;
    const breakdownTax = calculation.tax_breakdown.reduce((total, row) => total + row.amount, 0);
    if (
      calculation.livemode !== (environment === "live") ||
      calculation.currency !== code.toLowerCase() ||
      calculation.expires_at <= Math.floor(Date.now() / 1000) ||
      breakdownTax !== calculation.tax_amount_exclusive ||
      amountBeforeTax + calculation.tax_amount_exclusive !== calculation.amount_total
    ) {
      return { status: "unavailable" };
    }
    return {
      status: "calculated",
      calculationId: calculation.id,
      account: accountId,
      environment,
      currency: code,
      amountBeforeTax,
      tax: calculation.tax_amount_exclusive,
      amountTotal: calculation.amount_total,
      expiresAt: calculation.expires_at,
      taxabilityReasons: [
        ...new Set(calculation.tax_breakdown.map((row) => row.taxability_reason)),
      ],
    };
  } catch {
    return { status: "unavailable" };
  }
}

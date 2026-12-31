import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { isCanonicalTaxClass } from "./tax-class.ts";

export const historicalFeesSchema = z
  .array(
    z.strictObject({
      id: z.string().regex(/^\d{1,16}$/),
      name: z.string().trim().min(1).max(160),
      amount: z.int().positive().safe(),
    }),
  )
  .min(1)
  .max(100)
  .refine((fees) => new Set(fees.map(({ id }) => id)).size === fees.length, "Duplicate fee IDs.");

/** Historical untaxed fees retain their source IDs and never invoke checkout pricing. */
export function historicalFeeSnapshot(fees: z.infer<typeof historicalFeesSchema>) {
  const total = fees.reduce((sum, fee) => sum + BigInt(fee.amount), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Historical fees exceed supported bounds.", "CONFLICT");
  }
  return {
    total,
    fees: fees.map((fee) => ({
      ...fee,
      taxable: false,
      taxClass: null,
      taxes: [],
      taxAmount: 0,
      grossAmount: fee.amount,
    })),
  };
}

export const historicalTaxedFeesSchema = z.strictObject({
  fees: z
    .array(
      z.strictObject({
        id: z.string().regex(/^\d{1,16}$/),
        name: z.string().trim().min(1).max(160),
        amount: z.int().positive().safe(),
        taxClass: z.string().refine(isCanonicalTaxClass),
        taxes: z
          .array(
            z.strictObject({
              rateId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
              amount: z.int().positive().safe(),
            }),
          )
          .min(1)
          .max(100),
      }),
    )
    .min(1)
    .max(100),
  lines: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        taxClass: z.string().refine(isCanonicalTaxClass),
      }),
    )
    .min(1)
    .max(500),
});

export function historicalTaxedFeeSnapshot(
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>,
  input: z.infer<typeof historicalTaxedFeesSchema>,
  adjustments: {
    discounts?: ReadonlyMap<string, number>;
    shippingAmount?: number;
    taxBreakdown?: {
      priceBasis: "exclusive";
      lines: Array<{
        variantId: string;
        taxClass: string;
        amount: number;
        netAmount: number;
        taxAmount: number;
        grossAmount: number;
        taxes: Array<{ rateId: string; amount: number }>;
      }>;
      shipping: {
        taxClass: string | null;
        amount: number;
        netAmount: number;
        taxAmount: number;
        grossAmount: number;
        taxes: Array<{ rateId: string; amount: number }>;
      };
      taxAmount: number;
    };
  } = {},
) {
  const byVariant = new Map(input.lines.map((line) => [line.variantId, line]));
  if (
    byVariant.size !== items.length ||
    input.lines.length !== items.length ||
    new Set(input.fees.map((fee) => fee.id)).size !== input.fees.length
  ) {
    throw new CmsError("Historical fee allocations do not match.", "CONFLICT");
  }
  let tax = 0n;
  let net = 0n;
  const fees = input.fees.map((fee) => {
    if (new Set(fee.taxes.map(({ rateId }) => rateId)).size !== fee.taxes.length) {
      throw new CmsError("Duplicate historical fee tax rate.", "CONFLICT");
    }
    const amount = fee.taxes.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
    const gross = BigInt(fee.amount) + amount;
    if (gross > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CmsError("Historical fee exceeds supported bounds.", "CONFLICT");
    }
    tax += amount;
    net += BigInt(fee.amount);
    return { ...fee, taxable: true, taxAmount: Number(amount), grossAmount: Number(gross) };
  });
  if (tax + net > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Historical fees exceed supported bounds.", "CONFLICT");
  }
  const lines = items.map((item) => {
    const line = byVariant.get(item.variantId);
    const amount =
      BigInt(item.quantity) * BigInt(item.unitAmount) -
      BigInt(adjustments.discounts?.get(item.variantId) ?? 0);
    if (!line || amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CmsError("Historical fee product allocation is invalid.", "CONFLICT");
    }
    return {
      ...line,
      amount: Number(amount),
      netAmount: Number(amount),
      taxAmount: 0,
      grossAmount: Number(amount),
      taxes: [],
    };
  });
  const base = adjustments.taxBreakdown;
  if (
    base &&
    (base.lines.length !== lines.length ||
      base.lines.some((line) => byVariant.get(line.variantId)?.taxClass !== line.taxClass))
  ) {
    throw new CmsError("Historical fee and product tax classes disagree.", "CONFLICT");
  }
  const totalTax = tax + BigInt(base?.taxAmount ?? 0);
  if (totalTax > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Historical tax exceeds supported bounds.", "CONFLICT");
  }
  const shipping = adjustments.shippingAmount ?? 0;
  return {
    net,
    tax,
    fees,
    taxBreakdown: {
      priceBasis: "exclusive" as const,
      lines: base?.lines ?? lines,
      shipping: base?.shipping.taxAmount
        ? base.shipping
        : {
            taxClass: null,
            amount: shipping,
            netAmount: shipping,
            taxAmount: 0,
            grossAmount: shipping,
            taxes: [],
          },
      taxAmount: Number(totalTax),
    },
  };
}

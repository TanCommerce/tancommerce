import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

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

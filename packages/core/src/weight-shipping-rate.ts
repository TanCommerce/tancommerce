import { z } from "zod";
import type { StoreWeightUnit } from "./weight-unit.ts";

export const weightShippingRateSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  baseMinor: z.int().nonnegative().safe(),
  perGramMinor: z.number().nonnegative(),
});
export const optionalWeightShippingRateSchema = z.preprocess(
  (value) => (value === null || z.strictObject({}).safeParse(value).success ? undefined : value),
  weightShippingRateSchema.optional(),
);
export type WeightShippingRate = z.infer<typeof weightShippingRateSchema>;

const gramsPerUnit = { kg: 1000, g: 1, lbs: 453.59237, oz: 28.349523125 } as const;

export function weightShippingAmount(
  rate: WeightShippingRate,
  currency: string,
  unit: StoreWeightUnit,
  lines: ReadonlyArray<{ quantity: number; weight?: number }>,
) {
  if (rate.currency !== currency || lines.length === 0) {
    return null;
  }
  let weight = 0;
  for (const line of lines) {
    if (line.weight === undefined) {
      return null;
    }
    weight += line.weight * line.quantity;
  }
  const amount = rate.baseMinor + Math.round(weight * gramsPerUnit[unit] * rate.perGramMinor);
  return Number.isSafeInteger(amount) ? amount : null;
}

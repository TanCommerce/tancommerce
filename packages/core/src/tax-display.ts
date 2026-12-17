import { z } from "zod";

export const taxTotalDisplaySchema = z.enum(["single", "itemized"]);
export const taxPriceDisplaySchema = z.enum(["inclusive", "exclusive"]);

export const priceDisplaySuffixSchema = z
  .string()
  .max(256)
  .refine((value) => !/\{[^{}]+\}/u.test(value));

export type TaxTotalDisplay = z.infer<typeof taxTotalDisplaySchema>;
export type TaxPriceDisplay = z.infer<typeof taxPriceDisplaySchema>;

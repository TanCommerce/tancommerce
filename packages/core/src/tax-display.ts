import { z } from "zod";
import type { Money } from "./money.ts";

export const taxTotalDisplaySchema = z.enum(["single", "itemized"]);
export const taxPriceDisplaySchema = z.enum(["inclusive", "exclusive"]);

const priceTokens = /\{price_(?:including|excluding)_tax\}/gu;

/** Only the two supported tax placeholders are accepted in a price suffix. */
export const priceDisplaySuffixSchema = z
  .string()
  .max(256)
  .refine((value) => !/[{}]/u.test(value.replaceAll(priceTokens, "")));

export function hasDynamicPriceDisplaySuffix(value: string) {
  return /\{price_(?:including|excluding)_tax\}/u.test(value);
}

export type TaxPriceSuffix = {
  template: string;
  includingTax: Money;
  excludingTax: Money;
};

export type TaxTotalDisplay = z.infer<typeof taxTotalDisplaySchema>;
export type TaxPriceDisplay = z.infer<typeof taxPriceDisplaySchema>;

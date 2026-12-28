import { z } from "zod";

export const catalogCurrencies = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR", "JPY"] as const;

export const additionalCurrencyPricesSchema = z
  .array(z.object({ currency: z.enum(catalogCurrencies), amount: z.int().nonnegative() }))
  .max(catalogCurrencies.length - 1)
  .refine((prices) => new Set(prices.map(({ currency }) => currency)).size === prices.length, {
    message: "Enter only one additional price per currency.",
  });

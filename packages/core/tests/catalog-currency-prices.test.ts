import { expect, it } from "vite-plus/test";
import { additionalCurrencyPricesSchema } from "../src/catalog-currency-prices.ts";

it("accepts whole yen as a catalog price and rejects duplicate currencies", () => {
  expect(
    additionalCurrencyPricesSchema.safeParse([{ currency: "JPY", amount: 1250 }]).success,
  ).toBe(true);
  expect(
    additionalCurrencyPricesSchema.safeParse([{ currency: "JPY", amount: 12.5 }]).success,
  ).toBe(false);
  expect(
    additionalCurrencyPricesSchema.safeParse([
      { currency: "JPY", amount: 1 },
      { currency: "JPY", amount: 2 },
    ]).success,
  ).toBe(false);
});

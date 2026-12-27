import type { Money } from "tancommerce/money";

export type TaxPriceSuffix = {
  template: string;
  includingTax: Money;
  excludingTax: Money;
};

// The registry checkout starter can use an older core without this helper.
export function hasDynamicPriceDisplaySuffix(value: string) {
  return /\{price_(?:including|excluding)_tax\}/u.test(value);
}

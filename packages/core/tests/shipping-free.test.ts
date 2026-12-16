import { expect, it } from "vite-plus/test";
import { freeShippingMethodRuleSchema, isFreeShippingAvailable } from "../src/shipping-free.ts";
import type { FreeShippingMethodRule } from "../src/shipping-free.ts";

const input = {
  currency: "USD",
  displayedSubtotal: 5500,
  discount: 0,
  discountTax: 0,
  pricesIncludeTax: false,
  couponFreeShipping: false,
};

function available(
  requirement: "none" | "minimum_amount" | "coupon" | "either" | "both",
  overrides: Partial<typeof input> = {},
  methodOverrides: Partial<FreeShippingMethodRule> = {},
) {
  const method = freeShippingMethodRuleSchema.parse({
    type: "free",
    enabled: true,
    freeShippingRequirement: requirement,
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    freeShippingIgnoreDiscounts: false,
    ...methodOverrides,
  });
  return isFreeShippingAvailable(method, { ...input, ...overrides });
}

it("matches the pinned WooCommerce free-shipping requirement cases", () => {
  expect(available("minimum_amount", { discount: 1000 })).toBe(false);
  expect(
    available("minimum_amount", { discount: 1000 }, { freeShippingIgnoreDiscounts: true }),
  ).toBe(true);
  expect(
    available("minimum_amount", {
      displayedSubtotal: 5500,
      discount: 300,
      discountTax: 300,
      pricesIncludeTax: true,
    }),
  ).toBe(false);
  expect(
    available("minimum_amount", {
      displayedSubtotal: 5500,
      discount: 300,
      discountTax: 300,
      pricesIncludeTax: false,
    }),
  ).toBe(true);
  expect(available("either", { displayedSubtotal: 4000, couponFreeShipping: true })).toBe(true);
  expect(available("both", { displayedSubtotal: 4000, couponFreeShipping: true })).toBe(false);
  expect(available("both", { displayedSubtotal: 6000, couponFreeShipping: true })).toBe(true);
  expect(available("coupon", { couponFreeShipping: false })).toBe(false);
  expect(available("none", { displayedSubtotal: 0 })).toBe(true);
});

it("fails closed for unsupported threshold currencies and malformed amounts", () => {
  expect(available("minimum_amount", { currency: "EUR" })).toBe(false);
  expect(
    available("minimum_amount", {
      discount: Number.MAX_SAFE_INTEGER,
      discountTax: Number.MAX_SAFE_INTEGER,
    }),
  ).toBe(false);
});

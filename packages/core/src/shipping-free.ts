import { z } from "zod";

export const freeShippingMethodRuleSchema = z
  .object({
    type: z.literal("free"),
    enabled: z.boolean().default(true),
    freeShippingRequirement: z
      .enum(["none", "minimum_amount", "coupon", "either", "both"])
      .default("none"),
    freeShippingMinimumAmount: z.int().nonnegative().safe().default(0),
    freeShippingCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    freeShippingIgnoreDiscounts: z.boolean().default(false),
  })
  .superRefine((method, context) => {
    if (
      ["minimum_amount", "either", "both"].includes(method.freeShippingRequirement) &&
      method.freeShippingMinimumAmount > 0 &&
      !method.freeShippingCurrency
    ) {
      context.addIssue({
        code: "custom",
        path: ["freeShippingCurrency"],
        message: "A free-shipping minimum requires a currency.",
      });
    }
  });

export type FreeShippingMethodRule = z.infer<typeof freeShippingMethodRuleSchema>;

export function isFreeShippingAvailable(
  method: FreeShippingMethodRule,
  input: {
    currency: string;
    displayedSubtotal: number;
    discount: number;
    discountTax: number;
    pricesIncludeTax: boolean;
    couponFreeShipping: boolean;
  },
) {
  const minimumRequired = ["minimum_amount", "either", "both"].includes(
    method.freeShippingRequirement,
  );
  const usesMinimum =
    method.freeShippingRequirement === "minimum_amount" ||
    method.freeShippingRequirement === "either" ||
    method.freeShippingRequirement === "both";
  if (
    !Number.isSafeInteger(input.displayedSubtotal) ||
    input.displayedSubtotal < 0 ||
    !Number.isSafeInteger(input.discount) ||
    input.discount < 0 ||
    !Number.isSafeInteger(input.discountTax) ||
    input.discountTax < 0
  ) {
    return false;
  }
  if (
    usesMinimum &&
    method.freeShippingMinimumAmount > 0 &&
    method.freeShippingCurrency !== input.currency
  ) {
    return false;
  }

  let minimumMet = true;
  if (minimumRequired) {
    const discounts = method.freeShippingIgnoreDiscounts
      ? 0
      : input.discount + (input.pricesIncludeTax ? input.discountTax : 0);
    if (!Number.isSafeInteger(discounts)) {
      return false;
    }
    const amountAfterDiscounts = Math.max(0, input.displayedSubtotal - discounts);
    minimumMet = amountAfterDiscounts >= method.freeShippingMinimumAmount;
  }
  const couponMet = input.couponFreeShipping;

  switch (method.freeShippingRequirement) {
    case "minimum_amount":
      return minimumMet;
    case "coupon":
      return couponMet;
    case "either":
      return minimumMet || couponMet;
    case "both":
      return minimumMet && couponMet;
    default:
      return true;
  }
}

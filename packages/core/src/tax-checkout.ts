import { z } from "zod";
import { isCanonicalTaxClass } from "./tax-class.ts";
import { calculateLineTax } from "./tax.ts";
import type { TaxDestination, TaxRateCandidate } from "./tax-rates.ts";
import { matchShippingTaxRates, matchTaxRates } from "./tax-rates.ts";
import type { ProductTaxStatus } from "./types.ts";

const checkoutTaxItemSchema = z.object({
  variantId: z.string().min(1),
  lineSubtotal: z.int().nonnegative().safe(),
  taxStatus: z.enum(["taxable", "shipping", "none"]),
  taxClass: z.string().refine(isCanonicalTaxClass),
});

const checkoutTaxDiscountSchema = z.strictObject({
  variantId: z.string().min(1),
  amount: z.int().nonnegative().safe(),
});

const taxRateCandidateSchema = z.strictObject({
  id: z.union([z.string(), z.number()]),
  country: z.string(),
  region: z.string().optional(),
  postcodes: z.array(z.string()).optional(),
  cities: z.array(z.string()).optional(),
  taxClass: z.string().optional(),
  priority: z.int().nonnegative().safe(),
  rateBps: z.int().nonnegative().safe(),
  compound: z.boolean().optional(),
  shipping: z.boolean().optional(),
});
const additionalTaxClassSchema = z.string().min(1).refine(isCanonicalTaxClass);

const checkoutTaxInputSchema = z.strictObject({
  items: z.array(checkoutTaxItemSchema),
  coupon: z
    .object({
      discount: z.int().nonnegative().safe(),
      lineDiscounts: z.array(checkoutTaxDiscountSchema),
    })
    .optional(),
  taxClassSlugs: z.array(additionalTaxClassSchema),
  rates: z.array(taxRateCandidateSchema),
  destination: z.object({
    country: z.string(),
    region: z.string().optional(),
    postcode: z.string().optional(),
    city: z.string().optional(),
  }),
  priceBasis: z.literal("exclusive"),
  shipping: z.strictObject({
    amount: z.int().nonnegative().safe(),
    taxClass: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("none") }),
      z.strictObject({ mode: z.literal("class"), slug: z.string().refine(isCanonicalTaxClass) }),
      z.strictObject({
        mode: z.literal("inherit"),
        classOrder: z.array(additionalTaxClassSchema),
      }),
    ]),
  }),
});

export type CheckoutTaxItem = Readonly<{
  variantId: string;
  lineSubtotal: number;
  taxStatus: ProductTaxStatus;
  taxClass: string;
}>;

export type CheckoutShippingTaxClass =
  | { mode: "none" }
  | { mode: "class"; slug: string }
  | { mode: "inherit"; classOrder: ReadonlyArray<string> };

export type CheckoutTaxCalculation = {
  lines: Array<{
    variantId: string;
    taxClass: string;
    amount: number;
    netAmount: number;
    taxes: Array<{ rateId: number | string; amount: number }>;
    taxAmount: number;
    grossAmount: number;
  }>;
  shipping: {
    taxClass: string | null;
    amount: number;
    netAmount: number;
    taxes: Array<{ rateId: number | string; amount: number }>;
    taxAmount: number;
    grossAmount: number;
  };
  taxAmount: number;
};

function sumSafeAmounts(values: ReadonlyArray<number>): number {
  const sum = values.reduce((total, amount) => total + BigInt(amount), 0n);
  if (sum > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Checkout tax total exceeds the safe integer minor-unit range");
  }
  return Number(sum);
}

function resolveShippingTaxClass(
  items: ReadonlyArray<CheckoutTaxItem>,
  configuration: CheckoutShippingTaxClass,
): string | null {
  if (configuration.mode === "none") {
    return null;
  }
  if (configuration.mode === "class") {
    return configuration.slug;
  }

  const classes = [
    ...new Set(items.flatMap((item) => (item.taxStatus === "none" ? [] : [item.taxClass]))),
  ];
  if (classes.length === 0) {
    return null;
  }
  if (classes.includes("")) {
    return "";
  }
  if (classes.length === 1) {
    return classes[0] ?? "";
  }
  return configuration.classOrder.find((taxClass) => classes.includes(taxClass)) ?? "";
}

/**
 * Compose line-level exclusive checkout tax from trusted, server-derived cart data.
 * The host supplies the tax destination, published rate candidates, shipping amount, and
 * shipping-class policy. This helper does not select an address or configure store policy.
 */
export function calculateCheckoutTax(input: {
  items: ReadonlyArray<CheckoutTaxItem>;
  coupon?: Readonly<{
    discount: number;
    lineDiscounts: ReadonlyArray<{ variantId: string; amount: number }>;
  }>;
  /** Additional classes from `loadPublishedTaxClassSlugs`; the standard class is implicit. */
  taxClassSlugs: ReadonlyArray<string>;
  rates: ReadonlyArray<TaxRateCandidate>;
  destination: TaxDestination;
  priceBasis: "exclusive";
  shipping: { amount: number; taxClass: CheckoutShippingTaxClass };
}): CheckoutTaxCalculation {
  const parsed = checkoutTaxInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new TypeError("Checkout tax input is invalid");
  }
  const items = parsed.data.items;
  const taxClassSlugs = new Set(parsed.data.taxClassSlugs);
  if (taxClassSlugs.size !== parsed.data.taxClassSlugs.length) {
    throw new TypeError("Published checkout tax classes must be unique");
  }
  for (const item of items) {
    if (item.taxClass !== "" && !taxClassSlugs.has(item.taxClass)) {
      throw new TypeError(`Checkout tax class is not published: ${item.taxClass}`);
    }
  }
  if (
    (parsed.data.shipping.taxClass.mode === "class" &&
      parsed.data.shipping.taxClass.slug !== "" &&
      !taxClassSlugs.has(parsed.data.shipping.taxClass.slug)) ||
    (parsed.data.shipping.taxClass.mode === "inherit" &&
      parsed.data.shipping.taxClass.classOrder.some((taxClass) => !taxClassSlugs.has(taxClass)))
  ) {
    throw new TypeError("Checkout shipping tax policy references an unpublished class");
  }
  const variantIds = new Set<string>();
  for (const item of items) {
    if (variantIds.has(item.variantId)) {
      throw new TypeError(`Checkout tax variant ids must be unique: ${item.variantId}`);
    }
    variantIds.add(item.variantId);
  }

  const discounts = new Map<string, number>();
  for (const discount of parsed.data.coupon?.lineDiscounts ?? []) {
    if (!variantIds.has(discount.variantId) || discounts.has(discount.variantId)) {
      throw new TypeError("Checkout tax coupon discounts must identify each cart line once");
    }
    discounts.set(discount.variantId, discount.amount);
  }
  if (parsed.data.coupon) {
    if (
      discounts.size !== items.length ||
      sumSafeAmounts([...discounts.values()]) !== parsed.data.coupon.discount
    ) {
      throw new RangeError("Checkout tax coupon discounts do not match the validated coupon total");
    }
  }

  // Validate all candidate rates and the host-selected destination even when every line is
  // non-taxable or no shipping tax class applies.
  matchTaxRates({
    rates: parsed.data.rates,
    destination: parsed.data.destination,
    taxClass: "",
  });

  const lines = items.map((item) => {
    const discount = discounts.get(item.variantId) ?? 0;
    if (discount > item.lineSubtotal) {
      throw new RangeError(`Checkout tax discount exceeds line subtotal: ${item.variantId}`);
    }
    const amount = item.lineSubtotal - discount;
    const rates =
      item.taxStatus === "taxable"
        ? matchTaxRates({
            rates: parsed.data.rates,
            destination: parsed.data.destination,
            taxClass: item.taxClass,
          })
        : [];
    const calculation = calculateLineTax({
      priceAmount: amount,
      rates,
      priceBasis: parsed.data.priceBasis,
    });
    return {
      variantId: item.variantId,
      taxClass: item.taxClass,
      amount,
      netAmount: calculation.netAmount,
      taxes: rates.flatMap((rate, index) => {
        const rateAmount = calculation.taxAmounts[index];
        return rateAmount === undefined ? [] : [{ rateId: rate.id, amount: rateAmount }];
      }),
      taxAmount: calculation.taxAmount,
      grossAmount: calculation.grossAmount,
    };
  });

  const shippingTaxClass = resolveShippingTaxClass(items, parsed.data.shipping.taxClass);
  const shippingRates =
    shippingTaxClass === null
      ? []
      : matchShippingTaxRates({
          rates: parsed.data.rates,
          destination: parsed.data.destination,
          taxClass: shippingTaxClass,
        });
  const shippingCalculation = calculateLineTax({
    priceAmount: parsed.data.shipping.amount,
    rates: shippingRates,
    priceBasis: parsed.data.priceBasis,
  });
  const shipping = {
    taxClass: shippingTaxClass,
    amount: parsed.data.shipping.amount,
    netAmount: shippingCalculation.netAmount,
    taxes: shippingRates.flatMap((rate, index) => {
      const rateAmount = shippingCalculation.taxAmounts[index];
      return rateAmount === undefined ? [] : [{ rateId: rate.id, amount: rateAmount }];
    }),
    taxAmount: shippingCalculation.taxAmount,
    grossAmount: shippingCalculation.grossAmount,
  };

  return {
    lines,
    shipping,
    taxAmount: sumSafeAmounts([...lines.map((line) => line.taxAmount), shipping.taxAmount]),
  };
}

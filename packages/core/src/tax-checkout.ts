import { z } from "zod";
import { isCanonicalTaxClass } from "./tax-class.ts";
import { calculateLineTax, calculateSubtotalLineTaxes } from "./tax.ts";
import type { TaxDestination, TaxRateCandidate } from "./tax-rates.ts";
import { matchShippingTaxRates, matchTaxRates } from "./tax-rates.ts";
import type { CheckoutTaxBreakdown, ProductTaxStatus } from "./types.ts";
import type { CheckoutShippingTaxClass } from "./shipping-tax-class.ts";
import type { TaxPriceBasis } from "./tax.ts";

export type { CheckoutShippingTaxClass } from "./shipping-tax-class.ts";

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
  removedTaxClassSlugs: z.array(additionalTaxClassSchema).default([]),
  rates: z.array(taxRateCandidateSchema),
  destination: z.object({
    country: z.string(),
    region: z.string().optional(),
    postcode: z.string().optional(),
    city: z.string().optional(),
  }),
  baseDestination: z
    .object({
      country: z.string(),
      region: z.string().optional(),
      postcode: z.string().optional(),
      city: z.string().optional(),
    })
    .optional(),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  rounding: z.enum(["line", "subtotal"]).default("line"),
  taxExempt: z.boolean().optional(),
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

export type CheckoutTaxCalculation = Omit<CheckoutTaxBreakdown, "priceBasis"> & {
  priceBasis: TaxPriceBasis;
};

export type CheckoutTaxRounding = "line" | "subtotal";

type CheckoutTaxRowInput = {
  priceAmount: number;
  rates: ReturnType<typeof matchTaxRates>;
  priceBasis: TaxPriceBasis;
};

function sumSafeAmounts(values: ReadonlyArray<number>): number {
  const sum = values.reduce((total, amount) => total + BigInt(amount), 0n);
  if (sum > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Checkout tax total exceeds the safe integer minor-unit range");
  }
  return Number(sum);
}

function calculateTaxRows(rows: ReadonlyArray<CheckoutTaxRowInput>, rounding: CheckoutTaxRounding) {
  if (rounding === "subtotal") {
    return calculateSubtotalLineTaxes(
      rows.map((row) => ({
        priceAmount: row.priceAmount,
        rates: row.rates.map((rate) => ({
          rateId: rate.id,
          rateBps: rate.rateBps,
          compound: rate.compound,
        })),
        priceBasis: row.priceBasis,
      })),
    );
  }
  return rows.map((row) =>
    calculateLineTax({
      priceAmount: row.priceAmount,
      rates: row.rates,
      priceBasis: row.priceBasis,
    }),
  );
}

/** Resolve the shipping class from trusted cart items and store policy. */
export function resolveCheckoutShippingTaxClass(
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
 * Compose checkout tax from trusted, server-derived cart data using line or subtotal rounding.
 * The host supplies the tax destination, published rate candidates, shipping amount, and
 * shipping-class policy. Product prices can be tax-inclusive or tax-exclusive. Shipping amounts
 * are tax-exclusive. For inclusive prices, `baseDestination` identifies the location whose tax is
 * already included in the catalog amount. When provided, the amount is recalculated by removing
 * base tax before applying destination tax. `taxExempt` is a trusted server-derived decision. An
 * exempt checkout suppresses product and shipping tax, and inclusive taxable prices require a
 * base destination so their embedded base tax can be removed. This helper does not select an
 * address, determine exemption eligibility, or configure store policy.
 */
export function calculateCheckoutTax(input: {
  items: ReadonlyArray<CheckoutTaxItem>;
  coupon?: Readonly<{
    discount: number;
    lineDiscounts: ReadonlyArray<{ variantId: string; amount: number }>;
  }>;
  /** Active additional class slugs from `loadTaxClassRegistry`; the standard class is implicit. */
  taxClassSlugs: ReadonlyArray<string>;
  /** Previously published classes whose saved products or settings still reference their slug. */
  removedTaxClassSlugs?: ReadonlyArray<string>;
  rates: ReadonlyArray<TaxRateCandidate>;
  destination: TaxDestination;
  baseDestination?: TaxDestination;
  priceBasis: TaxPriceBasis;
  /** Select per-line or subtotal rounding. The default is per-line rounding. */
  rounding?: CheckoutTaxRounding;
  /** Trusted server-derived shopper tax status. Never pass a client-provided exemption claim. */
  taxExempt?: boolean;
  shipping: { amount: number; taxClass: CheckoutShippingTaxClass };
}): CheckoutTaxCalculation {
  const parsed = checkoutTaxInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new TypeError("Checkout tax input is invalid");
  }
  const items = parsed.data.items;
  const taxExempt = parsed.data.taxExempt ?? false;
  if (
    taxExempt &&
    parsed.data.priceBasis === "inclusive" &&
    !parsed.data.baseDestination &&
    items.some((item) => item.taxStatus === "taxable")
  ) {
    throw new TypeError("Tax-exempt inclusive prices require a base destination");
  }
  const taxClassSlugs = new Set(parsed.data.taxClassSlugs);
  const removedTaxClassSlugs = new Set(parsed.data.removedTaxClassSlugs);
  if (
    taxClassSlugs.size !== parsed.data.taxClassSlugs.length ||
    removedTaxClassSlugs.size !== parsed.data.removedTaxClassSlugs.length ||
    [...removedTaxClassSlugs].some((slug) => taxClassSlugs.has(slug))
  ) {
    throw new TypeError("Active and removed checkout tax classes must be unique and disjoint");
  }
  for (const item of items) {
    if (
      item.taxClass !== "" &&
      !taxClassSlugs.has(item.taxClass) &&
      !removedTaxClassSlugs.has(item.taxClass)
    ) {
      throw new TypeError(`Checkout tax class is not published: ${item.taxClass}`);
    }
  }
  if (
    (parsed.data.shipping.taxClass.mode === "class" &&
      parsed.data.shipping.taxClass.slug !== "" &&
      !taxClassSlugs.has(parsed.data.shipping.taxClass.slug) &&
      !removedTaxClassSlugs.has(parsed.data.shipping.taxClass.slug)) ||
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
  if (parsed.data.priceBasis === "inclusive" && parsed.data.baseDestination) {
    matchTaxRates({
      rates: parsed.data.rates,
      destination: parsed.data.baseDestination,
      taxClass: "",
    });
  }

  const activeRates = parsed.data.rates.filter(
    (rate) => !removedTaxClassSlugs.has(rate.taxClass ?? ""),
  );

  const itemInputs = items.map((item) => {
    const discount = discounts.get(item.variantId) ?? 0;
    if (discount > item.lineSubtotal) {
      throw new RangeError(`Checkout tax discount exceeds line subtotal: ${item.variantId}`);
    }
    const amount = item.lineSubtotal - discount;
    const rates =
      item.taxStatus === "taxable" && !taxExempt
        ? matchTaxRates({
            rates: activeRates,
            destination: parsed.data.destination,
            taxClass: item.taxClass,
          })
        : [];
    const baseRates =
      parsed.data.priceBasis === "inclusive" &&
      parsed.data.baseDestination &&
      item.taxStatus === "taxable"
        ? matchTaxRates({
            rates: activeRates,
            destination: parsed.data.baseDestination,
            taxClass: item.taxClass,
          })
        : [];
    return { item, amount, rates, baseRates };
  });

  const hasBaseDestination =
    parsed.data.priceBasis === "inclusive" && parsed.data.baseDestination !== undefined;
  const baseTaxCalculations = hasBaseDestination
    ? calculateTaxRows(
        itemInputs.map(({ item, amount, baseRates }) => ({
          priceAmount: taxExempt ? item.lineSubtotal : amount,
          rates: baseRates,
          priceBasis: "inclusive",
        })),
        parsed.data.rounding,
      )
    : undefined;

  const lineTaxInputs = itemInputs.map(({ item, amount, rates }, index) => {
    const baseTaxCalculation = baseTaxCalculations?.[index];
    const taxAdjustedAmount = baseTaxCalculation ? amount - baseTaxCalculation.taxAmount : amount;
    if (taxAdjustedAmount < 0) {
      throw new RangeError("Checkout coupon discount exceeds the tax-adjusted line amount");
    }
    return {
      priceAmount: taxAdjustedAmount,
      rates,
      priceBasis: baseTaxCalculation ? "exclusive" : parsed.data.priceBasis,
      item,
      amount,
      baseTaxCalculation,
    };
  });

  const shippingTaxClass = resolveCheckoutShippingTaxClass(items, parsed.data.shipping.taxClass);
  const shippingRates =
    shippingTaxClass === null || taxExempt
      ? []
      : matchShippingTaxRates({
          rates: activeRates,
          destination: parsed.data.destination,
          taxClass: shippingTaxClass,
        });
  const calculations = calculateTaxRows(
    [
      ...lineTaxInputs.map(({ priceAmount, rates, priceBasis }) => ({
        priceAmount,
        rates,
        priceBasis,
      })),
      {
        priceAmount: parsed.data.shipping.amount,
        rates: shippingRates,
        priceBasis: "exclusive",
      },
    ],
    parsed.data.rounding,
  );
  const lines = lineTaxInputs.map(({ item, amount, rates, baseTaxCalculation }, index) => {
    const calculation = calculations[index];
    if (!calculation) {
      throw new RangeError("Checkout tax calculation did not return every product line");
    }
    return {
      variantId: item.variantId,
      taxClass: item.taxClass,
      ...(baseTaxCalculation ? { baseTaxAmount: baseTaxCalculation.taxAmount } : null),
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
  const shippingCalculation = calculations[lines.length];
  if (!shippingCalculation) {
    throw new RangeError("Checkout tax calculation did not return shipping");
  }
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
    priceBasis: parsed.data.priceBasis,
    lines,
    shipping,
    taxAmount: sumSafeAmounts([...lines.map((line) => line.taxAmount), shipping.taxAmount]),
  };
}

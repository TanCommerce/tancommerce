import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import {
  calculateCheckoutTax,
  loadTaxClassRegistry,
  loadPublishedTaxRateCandidates,
  loadStoreCheckoutTaxPolicy,
  loadPublishedProductTaxProfiles,
} from "tancommerce";
import type {
  CartItem,
  CheckoutDestination,
  CheckoutCouponPricingResolution,
  TanCommerceOptions,
  TaxDestination,
  TaxPriceBasis,
} from "tancommerce";

type CheckoutAdjustmentResolver = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]
>;

export type CmsCheckoutTaxResolverInput = Parameters<CheckoutAdjustmentResolver>[0];
export type CmsCheckoutTaxStorage = Pick<StorageOps, "getDocument" | "queryDocuments">;
type CheckoutCouponPricingResolver = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveCouponPricing"]
>;
export type CmsCheckoutCouponPricingInput = Parameters<CheckoutCouponPricingResolver>[0];

export type CmsCheckoutTaxResolverOptions = Readonly<{
  /** Override store settings with a host-selected tax address when needed. */
  resolveDestination?: (
    input: CmsCheckoutTaxResolverInput,
  ) => TaxDestination | null | Promise<TaxDestination | null>;
  /** Override the private store setting for whether product prices include tax. */
  priceBasis?:
    | TaxPriceBasis
    | ((
        input: CmsCheckoutTaxResolverInput,
        storage: CmsCheckoutTaxStorage,
      ) => TaxPriceBasis | Promise<TaxPriceBasis>);
  /** Resolve exemption from the host-authenticated shopper and host-owned evidence. */
  resolveTaxExempt?: (
    input: CmsCheckoutTaxResolverInput,
    storage: CmsCheckoutTaxStorage,
  ) => boolean | Promise<boolean>;
  /** Return the server-derived selected shipping amount, or null when the method is unavailable. */
  resolveShippingAmount: (
    input: CmsCheckoutTaxResolverInput,
    storage: CmsCheckoutTaxStorage,
  ) => number | null | Promise<number | null>;
}>;

function couponPricingFromTaxContext(
  input: CmsCheckoutCouponPricingInput,
  context: {
    storePolicyVersion: string;
    destination?: TaxDestination;
    taxExempt: boolean;
    priceBasis: TaxPriceBasis;
    rounding: "line" | "subtotal";
    baseDestination?: TaxDestination;
    rates: Awaited<ReturnType<typeof loadPublishedTaxRateCandidates>>;
    taxClassSlugs: ReadonlySet<string>;
    removedTaxClassSlugs: ReadonlySet<string>;
  },
): CheckoutCouponPricingResolution {
  let lineSubtotals = input.items.map(({ variantId, lineSubtotal }) => ({
    variantId,
    lineSubtotal,
  }));
  if (context.taxExempt && context.priceBasis === "inclusive" && context.baseDestination) {
    const baseTax = calculateCheckoutTax({
      items: input.items,
      taxClassSlugs: [...context.taxClassSlugs],
      removedTaxClassSlugs: [...context.removedTaxClassSlugs],
      rates: context.rates,
      destination: context.destination ?? context.baseDestination,
      baseDestination: context.baseDestination,
      priceBasis: context.priceBasis,
      rounding: context.rounding,
      taxExempt: true,
      shipping: { amount: 0, taxClass: { mode: "none" } },
    });
    lineSubtotals = baseTax.lines.map(({ variantId, amount, baseTaxAmount }) => ({
      variantId,
      lineSubtotal: amount - (baseTaxAmount ?? 0),
    }));
  }

  const version = createHash("sha256")
    .update(
      JSON.stringify([
        context.storePolicyVersion,
        context.taxExempt,
        context.priceBasis,
        context.rounding,
        context.baseDestination ?? null,
        context.rates,
        [...context.taxClassSlugs].sort(),
        [...context.removedTaxClassSlugs].sort(),
        lineSubtotals,
      ]),
    )
    .digest("hex");
  return { lineSubtotals, version };
}

/** Create paired tax callbacks so coupons use the same trusted prices as checkout tax. */
export function createCmsCheckoutTaxResolvers(options: CmsCheckoutTaxResolverOptions): {
  resolveCouponPricing: CheckoutCouponPricingResolver;
  resolveAdjustments: CheckoutAdjustmentResolver;
} {
  return {
    resolveCouponPricing: (input) => resolveCmsCheckoutCouponPricing(options, input),
    resolveAdjustments: createCmsCheckoutTaxResolver(options),
  };
}

async function resolveCmsCheckoutCouponPricing(
  options: CmsCheckoutTaxResolverOptions,
  input: CmsCheckoutCouponPricingInput,
): Promise<CheckoutCouponPricingResolution> {
  const storage = await getStorage();
  const storePolicy = await loadStoreCheckoutTaxPolicy(storage);
  if (!storePolicy.enabled) {
    return couponPricingFromTaxContext(input, {
      storePolicyVersion: storePolicy.version,
      taxExempt: false,
      priceBasis: "exclusive",
      rounding: storePolicy.rounding,
      rates: [],
      taxClassSlugs: new Set(),
      removedTaxClassSlugs: new Set(),
    });
  }
  let destination: TaxDestination | null;
  if (options.resolveDestination) {
    destination = await options.resolveDestination(input);
  } else {
    switch (storePolicy.calculationBasedOn) {
      case "shipping":
        destination = input.checkoutDestination ?? null;
        break;
      case "billing":
        if (!input.billingDestination) {
          throw new CmsError("Enter a billing location to calculate tax.", "CONFLICT", {
            reason: "TAX_BILLING_DESTINATION_REQUIRED",
          });
        }
        destination = input.billingDestination;
        break;
      case "base":
        destination = storePolicy.shopTaxAddress ?? null;
        break;
    }
  }

  const taxExempt = options.resolveTaxExempt
    ? await options.resolveTaxExempt(input, storage)
    : false;
  if (typeof taxExempt !== "boolean") {
    throw new CmsError("The shopper tax status could not be verified.", "CONFLICT", {
      reason: "TAX_EXEMPTION_UNAVAILABLE",
    });
  }

  const priceBasis =
    typeof options.priceBasis === "function"
      ? await options.priceBasis(input, storage)
      : (options.priceBasis ?? storePolicy.priceBasis);
  const baseDestination = priceBasis === "inclusive" ? storePolicy.shopTaxAddress : undefined;
  if (taxExempt && priceBasis === "inclusive" && !baseDestination) {
    throw new CmsError(
      "Configure the store tax address before calculating inclusive product prices.",
      "CONFLICT",
      { reason: "TAX_BASE_DESTINATION_REQUIRED" },
    );
  }

  let rates: Awaited<ReturnType<typeof loadPublishedTaxRateCandidates>> = [];
  let taxClassSlugs: ReadonlySet<string> = new Set();
  let removedTaxClassSlugs: ReadonlySet<string> = new Set();
  if (taxExempt && priceBasis === "inclusive" && baseDestination) {
    const [registry, publishedRates] = await Promise.all([
      loadTaxClassRegistry(storage),
      loadPublishedTaxRateCandidates(storage),
    ]);
    taxClassSlugs = registry.active;
    removedTaxClassSlugs = registry.removed;
    rates = publishedRates;
  }
  return couponPricingFromTaxContext(input, {
    storePolicyVersion: storePolicy.version,
    ...(destination ? { destination } : null),
    taxExempt,
    priceBasis,
    rounding: storePolicy.rounding,
    ...(baseDestination ? { baseDestination } : null),
    rates,
    taxClassSlugs,
    removedTaxClassSlugs,
  });
}

/** Create a starter checkout resolver using published tax data from TanStack CMS storage. */
export function createCmsCheckoutTaxResolver(
  options: CmsCheckoutTaxResolverOptions,
): CheckoutAdjustmentResolver {
  return async (input) => {
    const initialStorage = await getStorage();
    const initialPolicy = await loadStoreCheckoutTaxPolicy(initialStorage);
    if (!initialPolicy.enabled) {
      if (input.couponPricing) {
        const pricing = couponPricingFromTaxContext(input, {
          storePolicyVersion: initialPolicy.version,
          taxExempt: false,
          priceBasis: "exclusive",
          rounding: initialPolicy.rounding,
          rates: [],
          taxClassSlugs: new Set(),
          removedTaxClassSlugs: new Set(),
        });
        if (pricing.version !== input.couponPricing.version) {
          throw new CmsError("Checkout pricing changed while applying coupons.", "CONFLICT", {
            reason: "COUPON_PRICING_CHANGED",
          });
        }
      }
      const shippable = input.items.filter((item) => item.requiresShipping !== false);
      const shipping = shippable.length
        ? await options.resolveShippingAmount({ ...input, items: shippable }, initialStorage)
        : 0;
      if (shipping === null) {
        return null;
      }
      return {
        shipping,
        discount: 0,
        tax: 0,
        adjustmentVersion: initialPolicy.version,
        ...(input.shippingMethodId ? { shippingMethodId: input.shippingMethodId } : null),
      };
    }
    let destination: TaxDestination | null;
    let storage: CmsCheckoutTaxStorage | undefined = initialStorage;
    let storePolicy: Awaited<ReturnType<typeof loadStoreCheckoutTaxPolicy>> | undefined =
      initialPolicy;
    if (options.resolveDestination) {
      destination = await options.resolveDestination(input);
    } else {
      switch (initialPolicy.calculationBasedOn) {
        case "shipping":
          destination = input.checkoutDestination ?? null;
          break;
        case "billing":
          destination = input.billingDestination ?? null;
          break;
        case "base":
          destination = storePolicy.shopTaxAddress ?? null;
          break;
      }
    }
    storage ??= await getStorage();
    const taxExempt = options.resolveTaxExempt
      ? await options.resolveTaxExempt(input, storage)
      : false;
    if (typeof taxExempt !== "boolean") {
      throw new CmsError("The shopper tax status could not be verified.", "CONFLICT", {
        reason: "TAX_EXEMPTION_UNAVAILABLE",
      });
    }

    let priceBasis: TaxPriceBasis;
    if (typeof options.priceBasis === "function") {
      priceBasis = await options.priceBasis(input, storage);
    } else if (options.priceBasis !== undefined) {
      priceBasis = options.priceBasis;
    } else {
      storePolicy ??= await loadStoreCheckoutTaxPolicy(storage);
      priceBasis = storePolicy.priceBasis;
    }
    if (priceBasis === "inclusive") {
      storePolicy ??= await loadStoreCheckoutTaxPolicy(storage);
    }
    storePolicy ??= await loadStoreCheckoutTaxPolicy(storage);
    const baseDestination = priceBasis === "inclusive" ? storePolicy?.shopTaxAddress : undefined;
    if (priceBasis === "inclusive" && !baseDestination) {
      throw new CmsError(
        "Configure the store tax address before calculating inclusive product prices.",
        "CONFLICT",
        { reason: "TAX_BASE_DESTINATION_REQUIRED" },
      );
    }
    if (!destination) {
      if (taxExempt && priceBasis === "inclusive" && baseDestination) {
        destination = baseDestination;
      } else {
        if (
          !options.resolveDestination &&
          storePolicy?.calculationBasedOn === "billing" &&
          !input.billingDestination
        ) {
          throw new CmsError("Enter a billing location to calculate tax.", "CONFLICT", {
            reason: "TAX_BILLING_DESTINATION_REQUIRED",
          });
        }
        return null;
      }
    }
    const hasShippableItems = input.items.some((item) => item.requiresShipping !== false);
    const shippingInput = hasShippableItems
      ? { ...input, items: input.items.filter((item) => item.requiresShipping !== false) }
      : undefined;
    const shipping = shippingInput
      ? await options.resolveShippingAmount(shippingInput, storage)
      : 0;
    if (shipping === null) {
      return null;
    }
    const [taxClassRegistry, rates] = await Promise.all([
      loadTaxClassRegistry(storage),
      loadPublishedTaxRateCandidates(storage),
    ]);
    const { active: taxClassSlugs, removed: removedTaxClassSlugs } = taxClassRegistry;
    const coupons = input.coupons ?? (input.coupon ? [input.coupon] : []);
    if (input.couponPricing) {
      storePolicy ??= await loadStoreCheckoutTaxPolicy(storage);
      const couponPricing = couponPricingFromTaxContext(input, {
        storePolicyVersion: storePolicy.version,
        destination,
        taxExempt,
        priceBasis,
        rounding: storePolicy.rounding,
        ...(baseDestination ? { baseDestination } : null),
        rates,
        taxClassSlugs,
        removedTaxClassSlugs,
      });
      if (couponPricing.version !== input.couponPricing.version) {
        throw new CmsError("Checkout pricing changed while applying coupons.", "CONFLICT", {
          reason: "COUPON_PRICING_CHANGED",
        });
      }
    }
    if (taxExempt && priceBasis === "inclusive" && coupons.length > 0) {
      if (!input.couponPricing) {
        throw new CmsError(
          "Coupon pricing must be derived from the tax-adjusted price.",
          "CONFLICT",
          {
            reason: "TAX_EXEMPT_COUPON_PRICING_REQUIRED",
          },
        );
      }
    }
    const couponDiscount = coupons.reduce((total, coupon) => total + BigInt(coupon.discount), 0n);
    if (couponDiscount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("Checkout coupon discount exceeds the safe integer minor-unit range");
    }
    const couponLineDiscounts = new Map<string, number>();
    for (const coupon of coupons) {
      for (const line of coupon.lineDiscounts) {
        couponLineDiscounts.set(
          line.variantId,
          (couponLineDiscounts.get(line.variantId) ?? 0) + line.amount,
        );
      }
    }
    const taxBreakdown = calculateCheckoutTax({
      items: input.items,
      ...(coupons.length > 0
        ? {
            coupon: {
              discount: Number(couponDiscount),
              lineDiscounts: input.items.map(({ variantId }) => ({
                variantId,
                amount: couponLineDiscounts.get(variantId) ?? 0,
              })),
            },
          }
        : null),
      taxClassSlugs: [...taxClassSlugs],
      removedTaxClassSlugs: [...removedTaxClassSlugs],
      rates,
      destination,
      ...(baseDestination ? { baseDestination } : null),
      priceBasis,
      rounding: storePolicy.rounding,
      taxExempt,
      shipping: {
        amount: shipping,
        taxClass:
          input.shippingMethodTaxStatus === "none" ? { mode: "none" } : input.shippingTaxClass,
      },
    });

    return {
      shipping,
      // Core applies the validated coupon amount after verifying this discounted tax breakdown.
      discount: 0,
      tax: taxBreakdown.taxAmount,
      taxBreakdown,
      adjustmentVersion: `${storePolicy?.version ?? "host-tax-policy"}:tax-exempt-${taxExempt ? "yes" : "no"}`,
      ...(input.shippingMethodId ? { shippingMethodId: input.shippingMethodId } : null),
    };
  };
}

/** Resolve Min/Max merchandise values using the same CMS tax policy as checkout. */
export function createCmsMinMaxOrderValueResolver(
  options: Omit<CmsCheckoutTaxResolverOptions, "resolveShippingAmount"> = {},
) {
  const resolveTax = createCmsCheckoutTaxResolver({
    ...options,
    resolveShippingAmount: () => 0,
  });
  return async (input: {
    stage: "cart" | "checkout";
    request: Request;
    items: ReadonlyArray<Readonly<CartItem>>;
    checkoutDestination?: Readonly<CheckoutDestination>;
    billingDestination?: Readonly<CheckoutDestination>;
  }) => {
    if (!input.items.length) {
      return [];
    }
    const currency = input.items[0].currency;
    if (input.items.some((item) => item.currency !== currency)) {
      return null;
    }
    const profiles = await loadPublishedProductTaxProfiles(
      input.items.map((item) => item.productId),
    );
    const items = input.items.map((item) => {
      const profile = profiles.get(item.productId);
      const amount =
        BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0);
      if (!profile || amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new CmsError("Order merchandise value is unavailable.", "CONFLICT", {
          reason: "ORDER_VALUE_UNAVAILABLE",
        });
      }
      return {
        ...item,
        lineSubtotal: Number(amount),
        taxStatus: profile.taxStatus,
        taxClass: profile.taxClass,
        requiresShipping: false,
      };
    });
    const subtotal = items.reduce((sum, item) => sum + BigInt(item.lineSubtotal), 0n);
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    const base =
      input.stage === "cart" ? (await loadStoreCheckoutTaxPolicy()).shopTaxAddress : undefined;
    const result = await resolveTax({
      request: input.request,
      items,
      currency,
      subtotal: Number(subtotal),
      shippingTaxClass: { mode: "none" },
      ...(base ? { checkoutDestination: base, billingDestination: base } : null),
      ...(input.checkoutDestination ? { checkoutDestination: input.checkoutDestination } : null),
      ...(input.billingDestination ? { billingDestination: input.billingDestination } : null),
    });
    if (!result?.taxBreakdown) {
      return null;
    }
    return result.taxBreakdown.lines.map(({ variantId, grossAmount }) => ({
      variantId,
      amount: grossAmount,
      currency,
    }));
  };
}

/** Resolve one-off POS charges together using published rates and store rounding. */
export function createCmsPosCustomAmountResolver(options: { taxClass: string }) {
  const resolveTax = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: ({ checkoutDestination }) => checkoutDestination ?? null,
    resolveShippingAmount: () => 0,
  });
  return async (
    input: Parameters<
      NonNullable<NonNullable<TanCommerceOptions["pointOfSale"]>["resolveCustomAmounts"]>
    >[0],
  ) => {
    if (!input.charges.some(({ taxable }) => taxable)) {
      return {
        charges: input.charges.map(() => ({ taxClass: null, taxes: [] })),
        version: "non-taxable",
      };
    }
    const hostFees = (input.hostFees ?? []).filter(({ taxable }) => taxable);
    const makeItem = (variantId: string, amount: number, taxable: boolean, taxClass: string) => ({
      variantId,
      productId: "pos_custom_tax",
      quantity: 1,
      unitAmount: amount,
      currency: input.currency,
      lineSubtotal: amount,
      requiresShipping: false,
      taxStatus: taxable ? ("taxable" as const) : ("none" as const),
      taxClass,
    });
    const hostItems = hostFees.map((fee, index) =>
      makeItem(`pos_host_tax_${index}`, fee.amount, true, fee.taxClass ?? ""),
    );
    const customItems = input.charges.map((charge, index) =>
      makeItem(`pos_custom_tax_${index}`, charge.amount, charge.taxable, options.taxClass),
    );
    async function resolveItems(items: typeof customItems) {
      const subtotal = items.reduce((sum, item) => sum + BigInt(item.lineSubtotal), 0n);
      if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
        return null;
      }
      const result = await resolveTax({
        request: input.request,
        currency: input.currency,
        subtotal: Number(subtotal),
        checkoutDestination: input.destination,
        billingDestination: input.destination,
        shippingTaxClass: { mode: "none" },
        items,
      });
      if (!result?.adjustmentVersion) {
        return null;
      }
      const lines = result.taxBreakdown?.lines;
      if (
        (!lines && result.tax !== 0) ||
        (lines &&
          (lines.length !== items.length ||
            result.tax !== lines.reduce((sum, line) => sum + line.taxAmount, 0)))
      ) {
        return null;
      }
      return { lines: lines ?? [], version: result.adjustmentVersion };
    }
    if (hostFees.length) {
      // Preserve the host's tax policy. Only redistribute rounding when its
      // original fee taxes agree with the CMS rate calculation.
      const baseline = await resolveItems(hostItems);
      if (
        !baseline ||
        hostFees.some((fee, index) => {
          const taxes = baseline.lines[index]?.taxes ?? [];
          return (
            taxes.length !== fee.taxes.length ||
            taxes.some(
              (tax) =>
                !fee.taxes.some(
                  (original) =>
                    String(original.rateId) === String(tax.rateId) &&
                    original.amount === tax.amount,
                ),
            )
          );
        })
      ) {
        return null;
      }
    }
    const result = await resolveItems([...hostItems, ...customItems]);
    if (!result) {
      return null;
    }
    return {
      charges: input.charges.map((charge, index) => ({
        taxClass: charge.taxable ? options.taxClass : null,
        taxes: result.lines[hostItems.length + index]?.taxes ?? [],
      })),
      ...(hostFees.length
        ? {
            hostFeeTaxes: hostFees.map((fee, index) => ({
              id: fee.id,
              taxes: result.lines[index]?.taxes ?? [],
            })),
          }
        : null),
      version: result.version,
    };
  };
}

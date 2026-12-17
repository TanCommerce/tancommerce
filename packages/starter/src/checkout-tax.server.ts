import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import {
  calculateCheckoutTax,
  loadPublishedTaxClassSlugs,
  loadPublishedTaxRateCandidates,
  loadStoreCheckoutTaxPolicy,
} from "tancommerce";
import type { TanCommerceOptions, TaxDestination, TaxPriceBasis } from "tancommerce";

type CheckoutAdjustmentResolver = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]
>;

export type CmsCheckoutTaxResolverInput = Parameters<CheckoutAdjustmentResolver>[0];
export type CmsCheckoutTaxStorage = Pick<StorageOps, "getDocument" | "queryDocuments">;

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

/** Create a starter checkout resolver using published tax data from TanStack CMS storage. */
export function createCmsCheckoutTaxResolver(
  options: CmsCheckoutTaxResolverOptions,
): CheckoutAdjustmentResolver {
  return async (input) => {
    let destination: TaxDestination | null;
    let storage: CmsCheckoutTaxStorage | undefined;
    let storePolicy: Awaited<ReturnType<typeof loadStoreCheckoutTaxPolicy>> | undefined;
    if (options.resolveDestination) {
      destination = await options.resolveDestination(input);
      if (!destination && options.priceBasis !== undefined) {
        return null;
      }
    } else {
      storage = await getStorage();
      storePolicy = await loadStoreCheckoutTaxPolicy(storage);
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
    if (!destination) {
      return null;
    }

    storage ??= await getStorage();
    const shipping = await options.resolveShippingAmount(input, storage);
    if (shipping === null) {
      return null;
    }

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
    const baseDestination = priceBasis === "inclusive" ? storePolicy?.shopTaxAddress : undefined;
    if (priceBasis === "inclusive" && !baseDestination) {
      throw new CmsError(
        "Configure the store tax address before calculating inclusive product prices.",
        "CONFLICT",
        { reason: "TAX_BASE_DESTINATION_REQUIRED" },
      );
    }
    const [taxClassSlugs, rates] = await Promise.all([
      loadPublishedTaxClassSlugs(storage),
      loadPublishedTaxRateCandidates(storage),
    ]);
    const coupons = input.coupons ?? (input.coupon ? [input.coupon] : []);
    if (taxExempt && priceBasis === "inclusive" && coupons.length > 0) {
      throw new CmsError(
        "Coupons cannot be combined with tax-exempt inclusive prices until coupon allocation uses the tax-adjusted amount.",
        "CONFLICT",
        { reason: "TAX_EXEMPT_COUPON_UNSUPPORTED" },
      );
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
      rates,
      destination,
      ...(baseDestination ? { baseDestination } : null),
      priceBasis,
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

import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import {
  calculateCheckoutTax,
  loadPublishedTaxClassSlugs,
  loadPublishedTaxRateCandidates,
} from "tancommerce";
import type { TanCommerceOptions, TaxDestination, TaxPriceBasis } from "tancommerce";

type CheckoutAdjustmentResolver = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]
>;

export type CmsCheckoutTaxResolverInput = Parameters<CheckoutAdjustmentResolver>[0];
export type CmsCheckoutTaxStorage = Pick<StorageOps, "getDocument" | "queryDocuments">;

export type CmsCheckoutTaxResolverOptions = Readonly<{
  /** The host selects the tax address and validates any shopper-provided location. */
  resolveDestination: (
    input: CmsCheckoutTaxResolverInput,
  ) => TaxDestination | null | Promise<TaxDestination | null>;
  /** The host selects whether product prices include tax for this checkout. */
  priceBasis:
    | TaxPriceBasis
    | ((
        input: CmsCheckoutTaxResolverInput,
        storage: CmsCheckoutTaxStorage,
      ) => TaxPriceBasis | Promise<TaxPriceBasis>);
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
    const destination = await options.resolveDestination(input);
    if (!destination) {
      return null;
    }

    const storage = await getStorage();
    const shipping = await options.resolveShippingAmount(input, storage);
    if (shipping === null) {
      return null;
    }

    const priceBasis =
      typeof options.priceBasis === "function"
        ? await options.priceBasis(input, storage)
        : options.priceBasis;
    const [taxClassSlugs, rates] = await Promise.all([
      loadPublishedTaxClassSlugs(storage),
      loadPublishedTaxRateCandidates(storage),
    ]);
    const taxBreakdown = calculateCheckoutTax({
      items: input.items,
      ...(input.coupon ? { coupon: input.coupon } : null),
      taxClassSlugs: [...taxClassSlugs],
      rates,
      destination,
      priceBasis,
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
      ...(input.shippingMethodId ? { shippingMethodId: input.shippingMethodId } : null),
    };
  };
}

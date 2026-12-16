import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { cartId, loadCatalogSelection, readOwnedCart } from "./cart-store.ts";
import { shippingMethodCollection } from "./collections/index.ts";
import type { CheckoutQuote, MarketplaceCheckoutConfig, StripeCheckoutOptions } from "./types.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { validateCommerce } from "./validation.ts";
import { createMarketplaceAllocation } from "./marketplace-allocation.ts";
import { resolveMarketplaceGovernance } from "./marketplace-governance.ts";
import { calculateCoupon } from "./coupon.ts";
import { freeShippingMethodRuleSchema, isFreeShippingAvailable } from "./shipping-free.ts";
import { loadPublishedTaxClassSlugs } from "./tax-classes.server.ts";

export const checkoutAdjustmentsSchema = z.object({
  shipping: z.int().nonnegative(),
  discount: z.int().nonnegative(),
  tax: z.int().nonnegative(),
  shippingMethodId: z.string().min(1).optional(),
});

const checkoutAdjustmentResolutionSchema = checkoutAdjustmentsSchema.extend({
  freeShippingThreshold: z
    .object({
      displayedSubtotal: z.int().nonnegative().safe(),
      discountTax: z.int().nonnegative().safe(),
      pricesIncludeTax: z.boolean(),
    })
    .optional(),
});

export type CheckoutPricing = {
  request: Request;
  resolveAdjustments?: StripeCheckoutOptions["resolveAdjustments"];
  validationExtensions?: Array<CommerceValidationExtension>;
  marketplace?: MarketplaceCheckoutConfig;
  transaction?: StorageOps;
};

const marketplaceSchema = z.strictObject({
  marketplaceId: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => value === value.trim()),
  policyRevision: z.string().min(1),
  defaultCommissionBps: z.int().min(0).max(10_000),
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
  lines: z.array(
    z.strictObject({
      variantId: z.string().min(1),
      sellerId: z.string().min(1).optional(),
      commissionBps: z.int().min(0).max(10_000).optional(),
    }),
  ),
  discounts: z.array(
    z.strictObject({
      id: z.string().min(1),
      amount: z.int().nonnegative(),
      eligibleLineIds: z.array(z.string().min(1)),
    }),
  ),
});

export async function getCheckoutQuote(
  name: string,
  owner: string,
  pricing: CheckoutPricing,
): Promise<CheckoutQuote> {
  // Prepare uniqueness before a host can wrap confirmation in an outer transaction.
  const { getCheckoutStorage } = await import("./checkout-store.ts");
  await getCheckoutStorage();
  const cart = await readOwnedCart(name, owner);
  const { quote } = await priceCheckoutCart(name, owner, cart, pricing);
  return quote;
}

export async function priceCheckoutCart(
  name: string,
  owner: string,
  cart: Awaited<ReturnType<typeof readOwnedCart>>,
  { request, resolveAdjustments, validationExtensions, marketplace, transaction }: CheckoutPricing,
): Promise<{
  quote: CheckoutQuote;
  inventory: Map<string, number | null>;
  marketplaceAllocation?: ReturnType<typeof createMarketplaceAllocation>;
}> {
  const selections = await Promise.all(
    cart.items.map(({ variantId, quantity }) => loadCatalogSelection(variantId, quantity)),
  );
  const customTaxClasses = new Set(
    selections.map(({ taxProfile }) => taxProfile.taxClass).filter((taxClass) => taxClass !== ""),
  );
  if (customTaxClasses.size > 0) {
    const configuredTaxClasses = await loadPublishedTaxClassSlugs(transaction);
    for (const taxClass of customTaxClasses) {
      if (!configuredTaxClasses.has(taxClass)) {
        throw new CmsError(
          "Product tax configuration is unavailable. Review the product tax class.",
          "CONFLICT",
          { reason: "TAX_CLASS_UNAVAILABLE" },
        );
      }
    }
  }
  const items = selections.map(({ item }) => ({
    ...item,
    lineSubtotal: item.unitAmount * item.quantity,
  }));
  const adjustmentItems = selections.map(({ item, taxProfile }) => ({
    ...item,
    lineSubtotal: item.unitAmount * item.quantity,
    ...taxProfile,
  }));
  const currency = items[0]?.currency;
  if (!currency) {
    throw new CmsError("Add an item before starting checkout.", "CONFLICT");
  }
  const validationVersions = await validateCommerce(
    validationExtensions,
    "checkout",
    items,
    request,
  );

  let subtotal = 0;
  const priceChanges: CheckoutQuote["priceChanges"] = [];
  for (const [index, item] of items.entries()) {
    if (item.currency !== currency) {
      throw new CmsError(
        "Checkout requires all items to be priced in the same currency.",
        "CONFLICT",
      );
    }
    subtotal += item.lineSubtotal;
    if (!Number.isSafeInteger(subtotal)) {
      throw new CmsError("The cart subtotal is too large.", "CONFLICT");
    }
    const previous = cart.items[index];
    if (previous.unitAmount !== item.unitAmount || previous.currency !== item.currency) {
      priceChanges.push({
        variantId: item.variantId,
        previous: { unitAmount: previous.unitAmount, currency: previous.currency },
        current: { unitAmount: item.unitAmount, currency: item.currency },
      });
    }
  }

  let coupon: Awaited<ReturnType<typeof calculateCoupon>> | undefined;
  if (cart.couponCode) {
    if (marketplace) {
      throw new CmsError(
        "Coupons are not available for marketplace checkout until seller discount allocation is configured.",
        "CONFLICT",
        { reason: "COUPON_MARKETPLACE_UNSUPPORTED" },
      );
    }
    coupon = await calculateCoupon(
      cart.couponCode,
      selections.map(({ item, productCategoryIds }) => ({ ...item, productCategoryIds })),
      currency,
      transaction,
      cartId(name, owner),
    );
  }
  const computed = resolveAdjustments
    ? await resolveAdjustments({
        request,
        items: adjustmentItems.map((item) => ({ ...item })),
        currency,
        subtotal,
        ...(coupon ? { coupon } : null),
      })
    : { shipping: 0, discount: 0, tax: 0 };
  const parsed = checkoutAdjustmentResolutionSchema.safeParse(computed);
  if (!parsed.success) {
    throw new CmsError(
      "Review your checkout options and select an available shipping method.",
      "CONFLICT",
      {
        reason: "ADJUSTMENTS_UNAVAILABLE",
      },
    );
  }
  const { freeShippingThreshold, ...resolvedAdjustments } = parsed.data;
  let adjustments = resolvedAdjustments;
  if (coupon) {
    if (adjustments.discount !== 0) {
      throw new CmsError(
        "A coupon cannot be combined with another checkout discount.",
        "CONFLICT",
        { reason: "COUPON_STACKING_UNSUPPORTED" },
      );
    }
    adjustments = { ...adjustments, discount: coupon.discount };
  }
  let shippingMethodRevision: number | undefined;
  if (adjustments.shippingMethodId) {
    const storage = transaction ?? (await getStorage());
    const selectedMethod = await storage.getDocument(
      shippingMethodCollection.name,
      adjustments.shippingMethodId,
    );
    if (selectedMethod?.deletedAt) {
      throw new CmsError(
        "Review your checkout options and select an available shipping method.",
        "CONFLICT",
        { reason: "ADJUSTMENTS_UNAVAILABLE" },
      );
    }
    if (selectedMethod?.doc.type === "free") {
      const freeMethod = freeShippingMethodRuleSchema.safeParse(selectedMethod.doc);
      const methodRevision = z.int().positive().safeParse(selectedMethod.doc._revision);
      const needsMinimum =
        freeMethod.success &&
        freeMethod.data.freeShippingMinimumAmount > 0 &&
        ["minimum_amount", "either", "both"].includes(freeMethod.data.freeShippingRequirement);
      if (
        !freeMethod.success ||
        !methodRevision.success ||
        !freeMethod.data.enabled ||
        (needsMinimum && !freeShippingThreshold) ||
        !isFreeShippingAvailable(freeMethod.data, {
          currency,
          displayedSubtotal: freeShippingThreshold?.displayedSubtotal ?? subtotal,
          discount: adjustments.discount,
          discountTax: freeShippingThreshold?.discountTax ?? 0,
          pricesIncludeTax: freeShippingThreshold?.pricesIncludeTax ?? false,
          couponFreeShipping: coupon?.freeShipping ?? false,
        }) ||
        adjustments.shipping !== 0
      ) {
        throw new CmsError(
          "Review your checkout options and select an available shipping method.",
          "CONFLICT",
          { reason: "ADJUSTMENTS_UNAVAILABLE" },
        );
      }
      shippingMethodRevision = methodRevision.data;
    }
  }
  const payableAmount = Number(
    BigInt(subtotal) +
      BigInt(adjustments.shipping) -
      BigInt(adjustments.discount) +
      BigInt(adjustments.tax),
  );
  if (!Number.isSafeInteger(payableAmount) || payableAmount <= 0) {
    throw new CmsError("The payable checkout amount is invalid.", "CONFLICT");
  }
  let marketplaceAllocation: ReturnType<typeof createMarketplaceAllocation> | undefined;
  if (marketplace) {
    try {
      let resolved = marketplaceSchema.parse(
        await marketplace.resolve({
          request,
          items: items.map((item) => ({ ...item })),
          currency,
          adjustments: { ...adjustments },
        }),
      );
      if (marketplace.policyManagement) {
        resolved = {
          ...resolved,
          ...(await resolveMarketplaceGovernance({
            config: marketplace.policyManagement,
            marketplaceId: resolved.marketplaceId,
            lines: resolved.lines,
            request,
            transaction,
          })),
        };
      }
      const lineOwners = new Map(resolved.lines.map((line) => [line.variantId, line]));
      if (
        lineOwners.size !== items.length ||
        resolved.lines.length !== items.length ||
        items.some((item) => !lineOwners.has(item.variantId)) ||
        resolved.discounts.reduce((total, discount) => total + BigInt(discount.amount), 0n) !==
          BigInt(adjustments.discount)
      ) {
        throw new Error("Marketplace allocation does not match the quote");
      }
      marketplaceAllocation = createMarketplaceAllocation({
        currency,
        marketplaceId: resolved.marketplaceId,
        policyRevision: resolved.policyRevision,
        defaultCommissionBps: resolved.defaultCommissionBps,
        feeBearer: resolved.feeBearer,
        routing: resolved.routing,
        shipping: adjustments.shipping,
        tax: adjustments.tax,
        payableAmount,
        discounts: resolved.discounts,
        lines: items.map((item) => {
          const owner = lineOwners.get(item.variantId);
          return {
            id: item.variantId,
            sellerId: owner?.sellerId,
            commissionBps: owner?.commissionBps,
            quantity: item.quantity,
            unitAmount: item.unitAmount,
          };
        }),
      });
    } catch {
      throw new CmsError("Marketplace checkout is unavailable. Review your cart.", "CONFLICT", {
        reason: "MARKETPLACE_ALLOCATION_UNAVAILABLE",
      });
    }
  }
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        name,
        owner,
        cart.revision,
        items,
        adjustmentItems,
        adjustments,
        payableAmount,
        ...(freeShippingThreshold ? [freeShippingThreshold] : []),
        ...(shippingMethodRevision ? [shippingMethodRevision] : []),
        ...(coupon ? [coupon, selections.map(({ productCategoryIds }) => productCategoryIds)] : []),
        selections.map(({ inventory }) => inventory === null),
        validationVersions,
        ...(marketplaceAllocation ? [marketplaceAllocation] : []),
      ]),
    )
    .digest("hex");
  return {
    quote: {
      version,
      currency,
      items,
      subtotal,
      priceChanges,
      adjustments,
      payableAmount,
      ...(coupon ? { coupon } : null),
    },
    inventory: new Map(selections.map(({ item, inventory }) => [item.variantId, inventory])),
    marketplaceAllocation,
  };
}

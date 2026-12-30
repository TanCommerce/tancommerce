import type { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { loadStoreDimensionUnit } from "./shipping-dimensions.ts";
import { pickupDetailsSchema } from "./shipping-pickup.ts";
import { optionalWeightShippingRateSchema, weightShippingAmount } from "./weight-shipping-rate.ts";
import { createHash } from "node:crypto";
import { shopperQuote } from "./shopper-quote.ts";
import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { itemLineSubtotal, priceConfiguredItem } from "./item-pricing.ts";
import type { CommerceItemPricingExtension } from "./types.ts";
import { z } from "zod";
import { cartId, loadConfiguredCatalogSelection, readOwnedCart } from "./cart-store.ts";
import {
  catalogCurrencies,
  shippingClassCollection,
  shippingMethodCollection,
} from "./collections/index.ts";
import type {
  CheckoutAdjustmentItem,
  CheckoutCoupon,
  CheckoutCouponPricingResolution,
  CheckoutFee,
  CheckoutQuote,
  MarketplaceCheckoutConfig,
  StripeCheckoutOptions,
} from "./types.ts";
import type { CheckoutDownloadSnapshot } from "./download-settings.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { validateCommerce } from "./validation.ts";
import { createMarketplaceAllocation, marketplaceQuoteTax } from "./marketplace-allocation.ts";
import { resolveMarketplaceGovernance } from "./marketplace-governance.ts";
import { vendorFixedCommissionSchema } from "./marketplace-commission.ts";
import { calculateCoupons, loadMarketplaceCouponOwners } from "./coupon.ts";
import { freeShippingMethodRuleSchema, isFreeShippingAvailable } from "./shipping-free.ts";
import { loadSellingCountries, requireSellingCountry } from "./store-selling-countries.ts";
import { loadStoreStockAlertSettings } from "./stock-alert-settings.ts";
import { loadTaxClassRegistry } from "./tax-classes.server.ts";
import { loadStoreTaxEnabled } from "./store-checkout-tax-policy.server.ts";
import { resolveCheckoutShippingTaxClass } from "./tax-checkout.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import { loadShippingZones, matchingShippingZones, resolveShippingZone } from "./shipping-zones.ts";
import { loadShippingMethodsForDestination } from "./shipping-methods.ts";
import { loadStoreWeightUnit } from "./shipping-weight.ts";
import { loadStoreShippingTaxClassPolicy } from "./shipping-tax-class.server.ts";
import type { CheckoutShippingTaxClass } from "./shipping-tax-class.ts";
import {
  calculateFlatRateShippingAmount,
  flatRateShippingClassSettingsSchema,
  optionalShippingCostExpressionSchema,
  shippingClassCostSchema,
} from "./shipping-class-cost.ts";

const safeMinorAmountSchema = z.int().nonnegative().safe();
const checkoutTaxRateAmountSchema = z.strictObject({
  rateId: z.union([z.string().min(1), z.int().positive().safe()]),
  amount: safeMinorAmountSchema,
});
const checkoutTaxLineSchema = z.strictObject({
  variantId: z.string().min(1),
  taxClass: z.string().refine(isCanonicalTaxClass),
  baseTaxAmount: safeMinorAmountSchema.optional(),
  amount: safeMinorAmountSchema,
  netAmount: safeMinorAmountSchema,
  taxes: z.array(checkoutTaxRateAmountSchema),
  taxAmount: safeMinorAmountSchema,
  grossAmount: safeMinorAmountSchema,
});
const checkoutShippingTaxSchema = z.strictObject({
  taxClass: z.string().refine(isCanonicalTaxClass).nullable(),
  amount: safeMinorAmountSchema,
  netAmount: safeMinorAmountSchema,
  taxes: z.array(checkoutTaxRateAmountSchema),
  taxAmount: safeMinorAmountSchema,
  grossAmount: safeMinorAmountSchema,
});
const checkoutTaxBreakdownSchema = z.strictObject({
  priceBasis: z.enum(["exclusive", "inclusive"]).default("exclusive"),
  lines: z.array(checkoutTaxLineSchema),
  shipping: checkoutShippingTaxSchema,
  taxAmount: safeMinorAmountSchema,
});
function stripeTaxComponentAmounts(row: { amount: number; tax: number }) {
  return {
    amount: row.amount,
    netAmount: row.amount,
    grossAmount: row.amount + row.tax,
    taxAmount: row.tax,
    taxes: row.tax > 0 ? [{ rateId: "stripe_tax", amount: row.tax }] : [],
  };
}

const checkoutFeeSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(160),
  amount: safeMinorAmountSchema,
  taxable: z.boolean(),
  taxClass: z.string().refine(isCanonicalTaxClass).nullable(),
  taxes: z.array(checkoutTaxRateAmountSchema).max(100),
  taxAmount: safeMinorAmountSchema,
  grossAmount: safeMinorAmountSchema,
});
const checkoutCouponPricingResolutionSchema = z.strictObject({
  lineSubtotals: z.array(
    z.strictObject({ variantId: z.string().min(1), lineSubtotal: safeMinorAmountSchema }),
  ),
  version: z.string().min(1).max(512),
});

export const checkoutAdjustmentsSchema = z.object({
  shipping: z.int().nonnegative(),
  discount: z.int().nonnegative(),
  tax: z.int().nonnegative(),
  taxBreakdown: checkoutTaxBreakdownSchema.optional(),
  fees: z.array(checkoutFeeSchema).max(100).optional(),
  shippingMethodId: z.string().min(1).optional(),
  pickup: pickupDetailsSchema.optional(),
  shippingPackages: z
    .array(
      z.object({
        id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
        amount: z.int().nonnegative().safe(),
        carrier: z.enum(["chowdeck-relay", "fez-delivery"]).optional(),
      }),
    )
    .max(20)
    .optional(),
});

const checkoutAdjustmentResolutionSchema = checkoutAdjustmentsSchema.extend({
  adjustmentVersion: z.string().min(1).optional(),
  shippingOffers: z
    .array(
      z.object({
        methodId: z.string().min(1).max(200),
        amount: z.int().nonnegative().safe(),
        revision: z.string().min(1).max(256),
        packages: checkoutAdjustmentsSchema.shape.shippingPackages,
      }),
    )
    .max(100)
    .optional(),
  marketplaceShippingPackages: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
        variantIds: z.array(z.string().min(1).max(256)).min(1).max(500),
        undiscountedAmount: safeMinorAmountSchema,
        amount: safeMinorAmountSchema,
        taxAmount: safeMinorAmountSchema.optional(),
        carrier: z.enum(["chowdeck-relay", "fez-delivery"]).optional(),
      }),
    )
    .max(20)
    .optional(),
  freeShippingThreshold: z
    .object({
      displayedSubtotal: z.int().nonnegative().safe(),
      discountTax: z.int().nonnegative().safe(),
      pricesIncludeTax: z.boolean(),
    })
    .optional(),
});
const selectedShippingMethodSchema = z
  .object({
    zone: z.string().trim().min(1),
    type: z.enum(["flat", "free", "pickup", "weight"]),
    taxStatus: z.enum(["taxable", "none"]).default("taxable"),
    enabled: z.boolean().default(true),
    flatRateAmountMinor: safeMinorAmountSchema.default(0),
    flatRateCostExpression: optionalShippingCostExpressionSchema,
    flatRateCurrency: z.enum(catalogCurrencies).optional(),
    weightRate: optionalWeightShippingRateSchema,
    pickup: pickupDetailsSchema.nullish(),
    pickupAcrossZones: z.boolean().default(false),
    pickupCostMinor: safeMinorAmountSchema.default(0),
    pickupCurrency: z.enum(catalogCurrencies).optional(),
    flatRateNoClassAmountMinor: safeMinorAmountSchema.default(0),
    flatRateNoClassCostExpression: optionalShippingCostExpressionSchema,
    flatRateClassCalculation: z.enum(["class", "order"]).default("class"),
    flatRateClassCosts: z.array(shippingClassCostSchema).default([]),
  })
  .superRefine((method, context) => {
    const classSettings = flatRateShippingClassSettingsSchema.safeParse({
      flatRateAmountMinor: method.flatRateAmountMinor,
      flatRateCostExpression: method.flatRateCostExpression,
      flatRateNoClassAmountMinor: method.flatRateNoClassAmountMinor,
      flatRateNoClassCostExpression: method.flatRateNoClassCostExpression,
      flatRateClassCalculation: method.flatRateClassCalculation,
      flatRateClassCosts: method.flatRateClassCosts,
    });
    if (!classSettings.success) {
      for (const issue of classSettings.error.issues) {
        context.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    }
    const hasConfiguredCost =
      method.flatRateAmountMinor > 0 ||
      method.flatRateCostExpression !== undefined ||
      method.flatRateNoClassAmountMinor > 0 ||
      method.flatRateNoClassCostExpression !== undefined ||
      method.flatRateClassCosts.some(
        ({ amountMinor, expression }) => (amountMinor ?? 0) > 0 || expression !== undefined,
      );
    if (method.type === "flat" && hasConfiguredCost && !method.flatRateCurrency) {
      context.addIssue({
        code: "custom",
        path: ["flatRateCurrency"],
        message: "Choose the currency for the flat rate cost.",
      });
    }
    if (method.type === "pickup" && method.pickupCostMinor > 0 && !method.pickupCurrency) {
      context.addIssue({
        code: "custom",
        path: ["pickupCurrency"],
        message: "Choose the currency for the local pickup cost.",
      });
    }
  });

function pickupShippingAmount(
  method: { pickupCostMinor?: number; pickupCurrency?: string },
  currency: string,
) {
  if (method.pickupCurrency && method.pickupCurrency !== currency) {
    return null;
  }
  return method.pickupCostMinor ?? 0;
}

function unavailableShippingSelection() {
  return new CmsError(
    "Review your checkout options and select an available shipping method.",
    "CONFLICT",
    { reason: "SHIPPING_METHOD_UNAVAILABLE" },
  );
}

async function assertKnownShippingClasses(storage: StorageOps, shippingClassIds: Array<string>) {
  for (const shippingClassId of new Set(shippingClassIds)) {
    const record = await storage.getDocument(shippingClassCollection.name, shippingClassId);
    if (!record || record.deletedAt) {
      throw new CmsError("A product shipping class is no longer available.", "CONFLICT", {
        reason: "SHIPPING_CLASS_UNAVAILABLE",
      });
    }
  }
}

type StripeTaxEvidence = NonNullable<ReturnType<typeof readCheckoutStripeTax>>;

export type CheckoutPricing = {
  request: Request;
  resolveCouponPricing?: StripeCheckoutOptions["resolveCouponPricing"];
  resolveAdjustments?: StripeCheckoutOptions["resolveAdjustments"];
  stripeTax?: StripeCheckoutOptions["stripeTax"];
  validationExtensions?: Array<CommerceValidationExtension>;
  itemPricingExtensions?: Array<CommerceItemPricingExtension>;
  marketplace?: MarketplaceCheckoutConfig;
  transaction?: StorageOps;
  /** Internal POS pricing mode. Never accepted from a shopper request. */
  pointOfSale?: {
    currency: string;
    resolveCouponShopper?: (
      transaction?: StorageOps,
    ) => Promise<{ key: string; billingEmail?: string }>;
    resolveCustomAmounts?: (hostFees: ReadonlyArray<CheckoutFee>) => Promise<{
      fees: Array<z.infer<typeof checkoutFeeSchema>>;
      hostFeeTaxes?: Array<{
        id: string;
        taxes: Array<{ rateId: string | number; amount: number }>;
      }>;
      version: string;
    }>;
  };
};

function safeSum(values: ReadonlyArray<number>): number | undefined {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : undefined;
}

function validTaxAmounts(
  row: {
    amount: number;
    netAmount: number;
    baseTaxAmount?: number;
    taxes: ReadonlyArray<{ amount: number }>;
    taxAmount: number;
    grossAmount: number;
  },
  priceBasis: "exclusive" | "inclusive",
): boolean {
  const rateTax = safeSum(row.taxes.map(({ amount }) => amount));
  const gross = BigInt(row.netAmount) + BigInt(row.taxAmount);
  const validBasisAmount =
    priceBasis === "inclusive"
      ? row.baseTaxAmount === undefined
        ? row.amount === row.grossAmount
        : row.baseTaxAmount <= row.amount &&
          BigInt(row.amount) - BigInt(row.baseTaxAmount) === BigInt(row.netAmount)
      : row.amount === row.netAmount;
  return (
    validBasisAmount &&
    rateTax === row.taxAmount &&
    gross <= BigInt(Number.MAX_SAFE_INTEGER) &&
    row.grossAmount === Number(gross)
  );
}

function validCheckoutFees(fees: ReadonlyArray<z.infer<typeof checkoutFeeSchema>>): boolean {
  const ids = new Set<string>();
  for (const fee of fees) {
    if (
      ids.has(fee.id) ||
      fee.amount !== fee.grossAmount - fee.taxAmount ||
      !validTaxAmounts(
        {
          amount: fee.amount,
          netAmount: fee.amount,
          taxes: fee.taxes,
          taxAmount: fee.taxAmount,
          grossAmount: fee.grossAmount,
        },
        "exclusive",
      ) ||
      (fee.taxable
        ? fee.taxClass === null
        : fee.taxClass !== null || fee.taxAmount !== 0 || fee.taxes.length !== 0)
    ) {
      return false;
    }
    ids.add(fee.id);
  }
  return safeSum(fees.map(({ grossAmount }) => grossAmount)) !== undefined;
}

function validCheckoutTaxBreakdown(input: {
  taxBreakdown: z.infer<typeof checkoutTaxBreakdownSchema>;
  items: ReadonlyArray<{
    variantId: string;
    lineSubtotal: number;
    taxStatus: string;
    taxClass: string;
  }>;
  subtotal: number;
  discount: number;
  coupon?: {
    discount: number;
    lineDiscounts: ReadonlyArray<{ variantId: string; amount: number }>;
  };
  expectedShippingTaxClass?: string | null;
  shipping: number;
  fees: ReadonlyArray<z.infer<typeof checkoutFeeSchema>>;
  tax: number;
}): boolean {
  const {
    taxBreakdown,
    items,
    subtotal,
    discount,
    coupon,
    expectedShippingTaxClass,
    shipping,
    fees,
    tax,
  } = input;
  if (
    taxBreakdown.taxAmount !== tax ||
    taxBreakdown.lines.length !== items.length ||
    taxBreakdown.shipping.amount !== shipping ||
    !validTaxAmounts(taxBreakdown.shipping, "exclusive") ||
    (expectedShippingTaxClass !== undefined &&
      taxBreakdown.shipping.taxAmount > 0 &&
      (expectedShippingTaxClass === null ||
        taxBreakdown.shipping.taxClass !== expectedShippingTaxClass))
  ) {
    return false;
  }

  const linesByVariant = new Map(taxBreakdown.lines.map((line) => [line.variantId, line]));
  if (linesByVariant.size !== taxBreakdown.lines.length) {
    return false;
  }
  const discountsByVariant = new Map(
    (coupon?.lineDiscounts ?? []).map(({ variantId, amount }) => [variantId, amount]),
  );
  if (discountsByVariant.size !== (coupon?.lineDiscounts.length ?? 0)) {
    return false;
  }

  let lineSubtotal = 0n;
  let taxTotal = BigInt(taxBreakdown.shipping.taxAmount);
  for (const fee of fees) {
    if (!validCheckoutFees([fee])) {
      return false;
    }
    taxTotal += BigInt(fee.taxAmount);
  }
  for (const item of items) {
    const line = linesByVariant.get(item.variantId);
    if (
      !line ||
      line.taxClass !== item.taxClass ||
      !validTaxAmounts(line, taxBreakdown.priceBasis)
    ) {
      return false;
    }
    const lineDiscount = discountsByVariant.get(item.variantId) ?? 0;
    if (
      lineDiscount > item.lineSubtotal ||
      line.amount > item.lineSubtotal ||
      (coupon && line.amount !== item.lineSubtotal - lineDiscount)
    ) {
      return false;
    }
    if (
      line.baseTaxAmount !== undefined &&
      (taxBreakdown.priceBasis !== "inclusive" ||
        line.baseTaxAmount > line.amount ||
        (item.taxStatus !== "taxable" && line.baseTaxAmount !== 0))
    ) {
      return false;
    }
    if (item.taxStatus !== "taxable" && line.taxAmount !== 0) {
      return false;
    }
    lineSubtotal += BigInt(line.amount);
    taxTotal += BigInt(line.taxAmount);
  }

  const expectedLineSubtotal = BigInt(subtotal) - BigInt(coupon?.discount ?? discount);
  return (
    lineSubtotal === expectedLineSubtotal &&
    taxTotal === BigInt(taxBreakdown.taxAmount) &&
    taxTotal <= BigInt(Number.MAX_SAFE_INTEGER)
  );
}

const marketplaceSchema = z.strictObject({
  marketplaceId: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => value === value.trim()),
  policyRevision: z.string().min(1),
  defaultCommissionBps: z.int().min(0).max(10_000),
  defaultVendorFixedCommission: vendorFixedCommissionSchema.optional(),
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
  lines: z.array(
    z
      .strictObject({
        variantId: z.string().min(1),
        sellerId: z.string().min(1).optional(),
        commissionBps: z.int().min(0).max(10_000).optional(),
        productCommissionBps: z.int().min(0).max(10_000).optional(),
        productVendorFixedCommission: vendorFixedCommissionSchema.optional(),
      })
      .refine(
        (line) =>
          !(
            line.productCommissionBps !== undefined &&
            line.productVendorFixedCommission !== undefined
          ) &&
          (line.sellerId !== undefined ||
            (line.productVendorFixedCommission === undefined &&
              line.productCommissionBps === undefined)),
      ),
  ),
  discounts: z.array(
    z.strictObject({
      id: z.string().min(1),
      amount: z.int().nonnegative(),
      eligibleLineIds: z.array(z.string().min(1)),
    }),
  ),
});

function verifyMarketplaceShippingPackages(input: {
  owners: ReadonlyMap<string, string | undefined>;
  sellerIds: ReadonlySet<string>;
  shippableIds: ReadonlySet<string>;
  packages: z.infer<typeof checkoutAdjustmentResolutionSchema>["marketplaceShippingPackages"];
  shipping: number;
}) {
  const covered = new Set<string>();
  const sellers = new Set<string>();
  const packageIds = new Set<string>();
  const allocations: Array<{ packageId: string; sellerId?: string; amount: number }> = [];
  const taxAllocations: Array<{ componentId: string; sellerId?: string; amount: number }> = [];
  for (const parcel of input.packages ?? []) {
    if (packageIds.has(parcel.id) || new Set(parcel.variantIds).size !== parcel.variantIds.length) {
      throw unavailableShippingSelection();
    }
    packageIds.add(parcel.id);
    const seller = input.owners.get(parcel.variantIds[0]);
    for (const id of parcel.variantIds) {
      if (!input.shippableIds.has(id) || input.owners.get(id) !== seller) {
        throw unavailableShippingSelection();
      }
      covered.add(id);
    }
    const waived = seller !== undefined && input.sellerIds.has(seller);
    if (parcel.amount !== (waived ? 0 : parcel.undiscountedAmount)) {
      throw unavailableShippingSelection();
    }
    if (waived) {
      sellers.add(seller);
    }
    allocations.push({
      packageId: parcel.id,
      ...(seller ? { sellerId: seller } : null),
      amount: parcel.amount,
    });
    if (parcel.taxAmount !== undefined) {
      if (parcel.amount === 0 && parcel.taxAmount > 0) {
        throw unavailableShippingSelection();
      }
      taxAllocations.push({
        componentId: `shipping:${parcel.id}`,
        ...(seller ? { sellerId: seller } : null),
        amount: parcel.taxAmount,
      });
    }
  }
  if (
    !input.packages?.length ||
    covered.size !== input.shippableIds.size ||
    sellers.size !== input.sellerIds.size ||
    safeSum(input.packages.map(({ amount }) => amount)) !== input.shipping
  ) {
    throw unavailableShippingSelection();
  }
  return {
    allocations,
    taxAllocations,
    packages: input.packages.map(({ id, amount, carrier }) => ({
      id,
      amount,
      ...(carrier ? { carrier } : null),
    })),
  };
}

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
  return shopperQuote(quote);
}

export async function priceCheckoutCart(
  name: string,
  owner: string,
  cart: Awaited<ReturnType<typeof readOwnedCart>>,
  {
    request,
    resolveCouponPricing,
    resolveAdjustments,
    stripeTax,
    validationExtensions,
    itemPricingExtensions,
    marketplace,
    transaction,
    pointOfSale,
  }: CheckoutPricing,
): Promise<{
  quote: CheckoutQuote;
  inventory: Map<string, number | null>;
  stockProductIds: Map<string, string>;
  backorders: Map<string, "no" | "notify" | "allow">;
  downloadSnapshot: Array<CheckoutDownloadSnapshot>;
  stripeTaxCalculation?: StripeTaxEvidence;
  marketplaceAllocation?: ReturnType<typeof createMarketplaceAllocation>;
  couponShopperKey?: string;
}> {
  requireSellingCountry(await loadSellingCountries(transaction), cart.billingDestination?.country);
  const stockSettings = await loadStoreStockAlertSettings(transaction);
  const selections = await Promise.all(
    cart.items.map(async ({ variantId, quantity, attributeTermIds, configuration }) => {
      const selection = await loadConfiguredCatalogSelection(
        variantId,
        quantity,
        {
          outOfStockThreshold: stockSettings.outOfStockThreshold,
          transaction,
          attributeTermIds,
          requestedCurrency: cart.selectedCurrency,
        },
        configuration,
        itemPricingExtensions,
      );
      return {
        ...selection,
        item: await priceConfiguredItem(
          selection.item,
          configuration,
          itemPricingExtensions,
          transaction,
          owner,
        ),
      };
    }),
  );
  if (
    (marketplace || pointOfSale) &&
    selections.some(({ item }) => item.configuration || item.lineAdjustment)
  ) {
    throw new CmsError(
      "Configured products are unavailable for this checkout channel.",
      "CONFLICT",
    );
  }
  if (pointOfSale) {
    const { assertPosProducts } = await import("./pos-eligibility.ts");
    await assertPosProducts(
      selections.map(({ item }) => item.productId),
      transaction,
    );
    if (selections.some(({ requiresShipping }) => !requiresShipping)) {
      throw new CmsError(
        "Virtual and digital POS products require a verified policy.",
        "CONFLICT",
        {
          reason: "POS_PRODUCT_TYPE_UNSUPPORTED",
        },
      );
    }
  }
  const downloadSnapshot = selections.flatMap(({ item, downloadSettings }) =>
    downloadSettings && downloadSettings.files.length > 0
      ? [
          {
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            files: downloadSettings.files.map((file) => ({ ...file })),
            downloadLimit: downloadSettings.downloadLimit,
            expiryDays: downloadSettings.expiryDays,
          },
        ]
      : [],
  );
  if (pointOfSale && downloadSnapshot.length > 0) {
    throw new CmsError("Downloadable POS products require a verified policy.", "CONFLICT", {
      reason: "POS_PRODUCT_TYPE_UNSUPPORTED",
    });
  }
  if (downloadSnapshot.reduce((count, line) => count + line.files.length, 0) > 100) {
    throw new CmsError("An order can contain at most 100 downloadable files.", "CONFLICT", {
      reason: "DOWNLOAD_FILE_LIMIT_EXCEEDED",
    });
  }
  if (marketplace && downloadSnapshot.length > 0) {
    throw new CmsError(
      "Digital downloads are not supported for marketplace checkout until seller-owned private delivery is configured.",
      "CONFLICT",
      { reason: "MARKETPLACE_DOWNLOADS_UNSUPPORTED" },
    );
  }
  const { loadCompetingStockReservations } = await import("./checkout-store.ts");
  const competingReservations = await loadCompetingStockReservations({
    cartKey: cartId(name, owner),
    variantIds: selections.map(({ item }) => item.variantId),
    stockProductIds: new Map(
      selections.flatMap(({ item, stockProductId }) =>
        stockProductId ? [[item.variantId, stockProductId] as const] : [],
      ),
    ),
    transaction,
  });
  const soldIndividuallyProducts = new Map<string, number>();
  for (const { item, soldIndividually } of selections) {
    if (soldIndividually) {
      soldIndividuallyProducts.set(
        item.productId,
        (soldIndividuallyProducts.get(item.productId) ?? 0) + item.quantity,
      );
    }
  }
  if ([...soldIndividuallyProducts.values()].some((quantity) => quantity > 1)) {
    throw new CmsError("This product can only be purchased once per order.", "CONFLICT", {
      reason: "SOLD_INDIVIDUALLY",
    });
  }
  const weightUnit = await loadStoreWeightUnit(transaction);
  const dimensionUnit = await loadStoreDimensionUnit(transaction);
  const shippingTaxClassConfiguration = resolveAdjustments
    ? await loadStoreShippingTaxClassPolicy(transaction)
    : undefined;
  const customTaxClasses = new Set(
    selections.map(({ taxProfile }) => taxProfile.taxClass).filter((taxClass) => taxClass !== ""),
  );
  if (customTaxClasses.size > 0) {
    const configuredTaxClasses = await loadTaxClassRegistry(transaction);
    for (const taxClass of customTaxClasses) {
      if (
        !configuredTaxClasses.active.has(taxClass) &&
        !configuredTaxClasses.removed.has(taxClass)
      ) {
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
    lineSubtotal: itemLineSubtotal(item),
  }));
  const requestedStock = new Map<string, number>();
  const shopperItems: CheckoutQuote["items"] = items.map((item, index) => {
    const selection = selections[index];
    const stockKey = selection?.stockProductId
      ? "product:" + selection.stockProductId
      : "variant:" + item.variantId;
    const quantity = (requestedStock.get(stockKey) ?? 0) + item.quantity;
    requestedStock.set(stockKey, quantity);
    return selection?.backorders === "notify" &&
      selection.inventory !== null &&
      quantity > Math.max(0, selection.inventory - (competingReservations.get(item.variantId) ?? 0))
      ? { ...item, backorderNotice: true as const }
      : item;
  });
  const shippingValues = new Map<string, Array<string>>();
  const adjustmentItems = await Promise.all(
    selections.map(
      async ({
        item,
        taxProfile,
        shippingClassId,
        requiresShipping,
        weight,
        dimensions,
        bundleContainer,
      }) => {
        const base: CheckoutAdjustmentItem = {
          ...item,
          lineSubtotal: itemLineSubtotal(item),
          requiresShipping: !pointOfSale && requiresShipping,
          ...taxProfile,
          ...(requiresShipping && shippingClassId ? { shippingClassId } : null),
          ...(requiresShipping && weight !== undefined ? { weight, weightUnit } : null),
          ...(requiresShipping && dimensions ? { dimensions, dimensionUnit } : null),
        };
        if (pointOfSale) {
          return base;
        }
        let projected = false;
        for (const extension of itemPricingExtensions ?? []) {
          const configuration = item.configuration?.[extension.id];
          if (!extension.projectShipping || configuration === undefined) {
            continue;
          }
          const projection = await extension.projectShipping({
            item: base,
            configuration,
            transaction,
            bundleContainer,
          });
          if (!projection) {
            continue;
          }
          if (
            projected ||
            (projection.weight !== undefined &&
              (!Number.isFinite(projection.weight) || projection.weight < 0))
          ) {
            throw new CmsError("Product shipping configuration is invalid.", "CONFLICT");
          }
          projected = true;
          if (projection.valueVariantIds) {
            const ids = projection.valueVariantIds;
            if (
              !projection.requiresShipping ||
              !ids.length ||
              new Set(ids).size !== ids.length ||
              !ids.includes(item.variantId) ||
              ids.some((id) => !items.some((line) => line.variantId === id))
            ) {
              throw new CmsError("Product shipping value is invalid.", "CONFLICT");
            }
            shippingValues.set(item.variantId, ids);
            const value = ids.reduce(
              (sum, id) =>
                sum + BigInt(itemLineSubtotal(items.find((line) => line.variantId === id)!)),
              0n,
            );
            if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
              throw new CmsError("Product shipping value is too large.", "CONFLICT");
            }
            base.shippingValue = Number(value);
          }
          base.requiresShipping = projection.requiresShipping;
          if (!projection.requiresShipping) {
            delete base.shippingClassId;
            delete base.weight;
            delete base.weightUnit;
            delete base.dimensions;
            delete base.dimensionUnit;
          } else {
            if (projection.weight !== undefined) {
              base.weight = projection.weight;
              base.weightUnit = weightUnit;
            }
            if (projection.shippingClassId) {
              base.shippingClassId = projection.shippingClassId;
            }
            if (projection.dimensions) {
              base.dimensions = projection.dimensions;
              base.dimensionUnit = dimensionUnit;
            }
          }
        }
        return base;
      },
    ),
  );
  const shippingRequired =
    !pointOfSale && adjustmentItems.some(({ requiresShipping }) => requiresShipping);
  const shippingClassIds = adjustmentItems
    .filter(({ requiresShipping }) => requiresShipping)
    .map(({ shippingClassId }) => shippingClassId);
  const currency =
    items[0]?.currency ?? (pointOfSale?.resolveCustomAmounts ? pointOfSale.currency : undefined);
  if (!currency) {
    throw new CmsError("Add an item before starting checkout.", "CONFLICT");
  }
  if (pointOfSale && currency !== pointOfSale.currency) {
    throw new CmsError("This cart currency is unavailable for cash at this location.", "CONFLICT", {
      reason: "POS_CURRENCY_UNSUPPORTED",
    });
  }
  const validationVersions = await validateCommerce(
    validationExtensions,
    "checkout",
    items,
    request,
    {
      ...(cart.checkoutDestination ? { checkoutDestination: cart.checkoutDestination } : null),
      ...(cart.billingDestination ? { billingDestination: cart.billingDestination } : null),
    },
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

  let coupons: Array<CheckoutCoupon> = [];
  const marketplaceFreeShippingSellerIds = new Set<string>();
  let marketplaceCouponOwners: Awaited<ReturnType<typeof loadMarketplaceCouponOwners>> | undefined;
  let couponPricing: CheckoutCouponPricingResolution | undefined;
  let couponShopper: { key: string; billingEmail?: string } | undefined;
  const couponLineSubtotals = new Map(
    items.map(({ variantId, lineSubtotal }) => [variantId, lineSubtotal]),
  );
  if (cart.couponCodes.length > 0) {
    if (pointOfSale) {
      if (pointOfSale.resolveCouponShopper) {
        couponShopper = await pointOfSale.resolveCouponShopper(transaction);
        const { assertCouponBillingEmail } = await import("./coupon.ts");
        await assertCouponBillingEmail(cart.couponCodes, couponShopper.billingEmail, transaction);
      } else {
        const { assertPosCoupons } = await import("./coupon.ts");
        await assertPosCoupons(cart.couponCodes, transaction);
      }
    }
    if (marketplace) {
      marketplaceCouponOwners = await loadMarketplaceCouponOwners(marketplace, request, items);
    }
    if (resolveCouponPricing) {
      const resolvedPricing = await resolveCouponPricing({
        request,
        items: adjustmentItems.map((item) => ({ ...item })),
        currency,
        subtotal,
        shippingTaxClass:
          shippingTaxClassConfiguration?.policy ??
          ({ mode: "inherit", classOrder: [] } satisfies CheckoutShippingTaxClass),
        ...(cart.shippingMethodId && shippingRequired
          ? { shippingMethodId: cart.shippingMethodId }
          : null),
        ...(cart.checkoutDestination ? { checkoutDestination: cart.checkoutDestination } : null),
        ...(cart.billingDestination ? { billingDestination: cart.billingDestination } : null),
      });
      const parsedPricing = checkoutCouponPricingResolutionSchema.safeParse(resolvedPricing);
      const pricedLines = new Map(
        parsedPricing.success
          ? parsedPricing.data.lineSubtotals.map((line) => [line.variantId, line.lineSubtotal])
          : [],
      );
      if (
        !parsedPricing.success ||
        pricedLines.size !== parsedPricing.data.lineSubtotals.length ||
        pricedLines.size !== items.length ||
        items.some((item) => {
          const amount = pricedLines.get(item.variantId);
          return amount === undefined || amount > item.lineSubtotal;
        })
      ) {
        throw new CmsError("Checkout coupon pricing is unavailable.", "CONFLICT", {
          reason: "COUPON_PRICING_UNAVAILABLE",
        });
      }
      couponPricing = parsedPricing.data;
      couponLineSubtotals.clear();
      for (const line of couponPricing.lineSubtotals) {
        couponLineSubtotals.set(line.variantId, line.lineSubtotal);
      }
    }
    const applied = await calculateCoupons(
      cart.couponCodes,
      selections.map(({ item, productCategoryIds, productBrandIds, onSale }) => ({
        ...item,
        lineSubtotal: couponLineSubtotals.get(item.variantId) ?? itemLineSubtotal(item),
        productCategoryIds,
        productBrandIds,
        onSale,
      })),
      currency,
      transaction,
      couponShopper?.key ?? cartId(name, owner),
      marketplaceCouponOwners,
    );
    coupons = applied.map(({ sellerFreeShippingId, ...coupon }) => {
      if (sellerFreeShippingId) {
        marketplaceFreeShippingSellerIds.add(sellerFreeShippingId);
      }
      return coupon;
    });
  }
  const couponDiscountByVariant = new Map<string, number>();
  let couponDiscountTotal = 0n;
  for (const appliedCoupon of coupons) {
    couponDiscountTotal += BigInt(appliedCoupon.discount);
    for (const line of appliedCoupon.lineDiscounts) {
      couponDiscountByVariant.set(
        line.variantId,
        (couponDiscountByVariant.get(line.variantId) ?? 0) + line.amount,
      );
    }
  }
  if (couponDiscountTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("The coupon discount is too large.", "CONFLICT");
  }
  const couponDiscount = Number(couponDiscountTotal);
  const couponSummary =
    coupons.length > 0
      ? {
          discount: couponDiscount,
          lineDiscounts: items.map(({ variantId }) => ({
            variantId,
            amount: couponDiscountByVariant.get(variantId) ?? 0,
          })),
        }
      : undefined;
  const shippingCostLines = adjustmentItems.flatMap(
    ({ variantId, quantity, lineSubtotal, shippingClassId, requiresShipping, weight }) =>
      requiresShipping
        ? [
            {
              ...(shippingClassId ? { shippingClassId } : null),
              quantity,
              lineSubtotal: (shippingValues.get(variantId) ?? [variantId]).reduce(
                (sum, id) =>
                  sum +
                  (couponLineSubtotals.get(id) ??
                    items.find((line) => line.variantId === id)?.lineSubtotal ??
                    lineSubtotal) -
                  (couponDiscountByVariant.get(id) ?? 0),
                0,
              ),
              ...(weight !== undefined ? { weight } : null),
            },
          ]
        : [],
  );
  let selectedMethodStorage: StorageOps | undefined;
  let preselectedMethodRecord: Awaited<ReturnType<StorageOps["getDocument"]>> | undefined;
  let preselectedMethod: z.infer<typeof selectedShippingMethodSchema> | undefined;
  let preselectedMethodRevision: number | undefined;
  if (cart.shippingMethodId && shippingRequired) {
    try {
      selectedMethodStorage = transaction ?? (await getStorage());
      preselectedMethodRecord = await selectedMethodStorage.getDocument(
        shippingMethodCollection.name,
        cart.shippingMethodId,
      );
    } catch {
      throw unavailableShippingSelection();
    }
    const parsedMethod =
      preselectedMethodRecord && !preselectedMethodRecord.deletedAt
        ? selectedShippingMethodSchema.safeParse(preselectedMethodRecord.doc)
        : null;
    const revision = z.int().positive().safeParse(preselectedMethodRecord?.doc._revision);
    if (
      !preselectedMethodRecord ||
      preselectedMethodRecord.deletedAt ||
      !parsedMethod?.success ||
      !revision.success ||
      !parsedMethod.data.enabled
    ) {
      throw unavailableShippingSelection();
    }
    preselectedMethod = parsedMethod.data;
    preselectedMethodRevision = revision.data;
  }
  const availableMethods =
    cart.checkoutDestination && shippingRequired
      ? await loadShippingMethodsForDestination(cart.checkoutDestination, transaction).catch(() => {
          throw unavailableShippingSelection();
        })
      : [];
  const configuredShippingAmount =
    preselectedMethod?.type === "pickup"
      ? pickupShippingAmount(preselectedMethod, currency)
      : preselectedMethod?.type === "weight" && preselectedMethod.weightRate
        ? weightShippingAmount(
            preselectedMethod.weightRate,
            currency,
            weightUnit,
            shippingCostLines,
          )
        : null;
  const computed = resolveAdjustments
    ? await resolveAdjustments({
        request,
        items: adjustmentItems.map((item) => ({ ...item })),
        currency,
        subtotal,
        ...(cart.checkoutDestination ? { checkoutDestination: cart.checkoutDestination } : null),
        ...(cart.billingDestination ? { billingDestination: cart.billingDestination } : null),
        ...(cart.shippingMethodId && shippingRequired
          ? { shippingMethodId: cart.shippingMethodId }
          : null),
        ...(preselectedMethod ? { shippingMethodTaxStatus: preselectedMethod.taxStatus } : null),
        ...(configuredShippingAmount !== null ? { configuredShippingAmount } : null),
        availableHostShippingMethodIds: availableMethods
          .filter((method) => method.type === "weight" && !method.weightRate)
          .map(({ id }) => id),
        shippingTaxClass:
          shippingTaxClassConfiguration?.policy ??
          ({ mode: "inherit", classOrder: [] } satisfies CheckoutShippingTaxClass),
        ...(coupons.length === 1 ? { coupon: coupons[0] } : null),
        ...(coupons.length > 0 ? { coupons } : null),
        ...(marketplaceFreeShippingSellerIds.size
          ? { marketplaceFreeShippingSellerIds: [...marketplaceFreeShippingSellerIds] }
          : null),
        ...(couponPricing ? { couponPricing } : null),
      })
    : {
        shipping: 0,
        discount: 0,
        tax: 0,
        ...(cart.shippingMethodId && shippingRequired
          ? { shippingMethodId: cart.shippingMethodId }
          : null),
      };
  const parsed = checkoutAdjustmentResolutionSchema.safeParse(computed);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === "fees")) {
      throw new CmsError("Checkout fees are unavailable.", "CONFLICT", {
        reason: "CHECKOUT_FEES_INVALID",
      });
    }
    if (shippingRequired && cart.shippingMethodId) {
      throw unavailableShippingSelection();
    }
    throw new CmsError(
      "Review your checkout options and select an available shipping method.",
      "CONFLICT",
      {
        reason: "ADJUSTMENTS_UNAVAILABLE",
      },
    );
  }
  const customAmounts = pointOfSale?.resolveCustomAmounts
    ? await pointOfSale.resolveCustomAmounts(parsed.data.fees ?? [])
    : undefined;
  if (customAmounts) {
    if (parsed.data.discount !== 0) {
      throw new CmsError("Custom amounts cannot be discounted.", "CONFLICT", {
        reason: "POS_CUSTOM_AMOUNT_DISCOUNT_UNSUPPORTED",
      });
    }
    const hostFees = parsed.data.fees ?? [];
    if (!validCheckoutFees(hostFees)) {
      throw new CmsError("Checkout fees are unavailable.", "CONFLICT", {
        reason: "CHECKOUT_FEES_INVALID",
      });
    }
    const taxableHostFees = hostFees.filter(({ taxable }) => taxable);
    const jointTax =
      customAmounts.fees.some(({ taxable }) => taxable) && taxableHostFees.length > 0;
    const allocations = customAmounts.hostFeeTaxes;
    if (
      (jointTax && !allocations) ||
      (allocations &&
        (!jointTax ||
          allocations.length !== taxableHostFees.length ||
          new Set(allocations.map(({ id }) => id)).size !== allocations.length))
    ) {
      throw new CmsError(
        "Custom amounts cannot be combined with separately taxed host fees.",
        "CONFLICT",
        {
          reason: "POS_CUSTOM_AMOUNT_FEE_TAX_UNSUPPORTED",
        },
      );
    }
    const updatedHostFees = hostFees.map((fee) => {
      if (!jointTax || !fee.taxable) {
        return fee;
      }
      const allocation = allocations?.find(({ id }) => id === fee.id);
      const originalRates = new Set(fee.taxes.map(({ rateId }) => String(rateId)));
      const taxAmount = allocation
        ? safeSum(allocation.taxes.map(({ amount }) => amount))
        : undefined;
      const grossAmount = taxAmount === undefined ? undefined : safeSum([fee.amount, taxAmount]);
      if (
        !allocation ||
        taxAmount === undefined ||
        grossAmount === undefined ||
        allocation.taxes.length !== originalRates.size ||
        new Set(allocation.taxes.map(({ rateId }) => String(rateId))).size !== originalRates.size ||
        allocation.taxes.some(({ rateId }) => !originalRates.has(String(rateId)))
      ) {
        throw new CmsError("POS fee tax allocation is unavailable.", "CONFLICT", {
          reason: "POS_CUSTOM_AMOUNT_TAX_UNAVAILABLE",
        });
      }
      return { ...fee, taxes: allocation.taxes, taxAmount, grossAmount };
    });
    const previousHostTax = safeSum(hostFees.map(({ taxAmount }) => taxAmount));
    const updatedHostTax = safeSum(updatedHostFees.map(({ taxAmount }) => taxAmount));
    const customTax = safeSum(customAmounts.fees.map(({ taxAmount }) => taxAmount));
    const totalTax =
      previousHostTax === undefined ||
      updatedHostTax === undefined ||
      customTax === undefined ||
      previousHostTax > parsed.data.tax
        ? undefined
        : safeSum([parsed.data.tax - previousHostTax, updatedHostTax, customTax]);
    if (
      totalTax === undefined ||
      hostFees.length + customAmounts.fees.length > 100 ||
      ((customTax !== 0 || totalTax !== parsed.data.tax) && !parsed.data.taxBreakdown) ||
      hostFees.some(({ id }) => id.startsWith("pos_custom_"))
    ) {
      throw new CmsError("POS custom amount tax is unavailable.", "CONFLICT", {
        reason: "POS_CUSTOM_AMOUNT_TAX_UNAVAILABLE",
      });
    }
    parsed.data = {
      ...parsed.data,
      tax: totalTax,
      fees: [...updatedHostFees, ...customAmounts.fees],
      ...(parsed.data.taxBreakdown
        ? { taxBreakdown: { ...parsed.data.taxBreakdown, taxAmount: totalTax } }
        : null),
    };
  }
  const taxEnabled = await loadStoreTaxEnabled(transaction ?? (await getStorage()));
  if (
    !taxEnabled.enabled &&
    (parsed.data.tax !== 0 || parsed.data.taxBreakdown?.priceBasis === "inclusive")
  ) {
    throw new CmsError("Checkout tax is disabled for this store.", "CONFLICT", {
      reason: "STORE_TAX_DISABLED",
    });
  }
  const fees = parsed.data.fees ?? [];
  const feeTax = safeSum(fees.map(({ taxAmount }) => taxAmount));
  const feeAmount = safeSum(fees.map(({ amount }) => amount));
  const feeGrossAmount = safeSum(fees.map(({ grossAmount }) => grossAmount));
  if (
    !validCheckoutFees(fees) ||
    feeTax === undefined ||
    feeAmount === undefined ||
    feeGrossAmount === undefined ||
    feeTax > parsed.data.tax
  ) {
    throw new CmsError("Checkout fees are unavailable.", "CONFLICT", {
      reason: "CHECKOUT_FEES_INVALID",
    });
  }
  if (
    !shippingRequired &&
    (parsed.data.shipping !== 0 || parsed.data.shippingMethodId !== undefined)
  ) {
    throw new CmsError(
      "The checkout resolver returned shipping for an order with no shippable products.",
      "CONFLICT",
      { reason: "SHIPPING_NOT_REQUIRED" },
    );
  }
  if (
    shippingRequired &&
    cart.shippingMethodId &&
    parsed.data.shippingMethodId !== cart.shippingMethodId
  ) {
    throw unavailableShippingSelection();
  }
  const expectedShippingTaxClass =
    !shippingTaxClassConfiguration ||
    preselectedMethod?.taxStatus === "none" ||
    (!preselectedMethod && parsed.data.shippingMethodId !== undefined)
      ? undefined
      : resolveCheckoutShippingTaxClass(
          adjustmentItems.filter(({ requiresShipping }) => requiresShipping),
          shippingTaxClassConfiguration.policy,
        );
  if (
    parsed.data.taxBreakdown &&
    !validCheckoutTaxBreakdown({
      taxBreakdown: parsed.data.taxBreakdown,
      items: adjustmentItems,
      subtotal,
      discount: parsed.data.discount,
      ...(couponSummary ? { coupon: couponSummary } : null),
      ...(expectedShippingTaxClass !== undefined ? { expectedShippingTaxClass } : null),
      shipping: parsed.data.shipping,
      fees,
      tax: parsed.data.tax,
    })
  ) {
    throw new CmsError("Checkout tax details do not match the server-priced cart.", "CONFLICT", {
      reason: "TAX_BREAKDOWN_INVALID",
    });
  }
  if (marketplace && fees.length > 0) {
    throw new CmsError(
      "Marketplace checkout does not support fee lines until seller and platform fee allocation is configured.",
      "CONFLICT",
      { reason: "MARKETPLACE_FEES_UNSUPPORTED" },
    );
  }
  if (
    marketplace &&
    !marketplace.allocateSellerTax &&
    parsed.data.taxBreakdown?.priceBasis === "inclusive" &&
    parsed.data.taxBreakdown.lines.some(
      (line) => line.taxAmount > 0 || (line.baseTaxAmount !== undefined && line.baseTaxAmount > 0),
    )
  ) {
    throw new CmsError(
      "Inclusive product tax requires seller tax allocation for marketplace checkout.",
      "CONFLICT",
      { reason: "MARKETPLACE_INCLUSIVE_TAX_UNSUPPORTED" },
    );
  }
  const {
    freeShippingThreshold,
    adjustmentVersion,
    shippingOffers,
    marketplaceShippingPackages,
    shippingPackages: _untrustedPackages,
    pickup: _untrustedPickup,
    ...resolvedAdjustments
  } = parsed.data;
  const hostOffers = new Map(shippingOffers?.map((offer) => [offer.methodId, offer]));
  if (shippingOffers && hostOffers.size !== shippingOffers.length) {
    throw unavailableShippingSelection();
  }
  let selectedHostOfferRevision: string | undefined;
  let adjustments: CheckoutQuote["adjustments"] = resolvedAdjustments;
  if (coupons.length > 0) {
    if (adjustments.discount !== 0) {
      throw new CmsError(
        "A coupon cannot be combined with another checkout discount.",
        "CONFLICT",
        { reason: "COUPON_STACKING_UNSUPPORTED" },
      );
    }
    adjustments = { ...adjustments, discount: couponDiscount };
  }
  let shippingMethodRequired = false;
  let shippingMethods: NonNullable<CheckoutQuote["shippingMethods"]> = [];
  let unsupportedShippingMethodCount = 0;
  if (cart.checkoutDestination && shippingRequired) {
    try {
      const storage = transaction ?? (await getStorage());
      const methods = availableMethods;
      shippingMethodRequired = !cart.shippingMethodId && methods.length > 0;
      const flatRates = methods.filter((method) => method.type === "flat");
      if (
        flatRates.some((method) => !method.flatRateCurrency || method.flatRateCurrency === currency)
      ) {
        await assertKnownShippingClasses(
          storage,
          shippingClassIds.flatMap((shippingClassId) => (shippingClassId ? [shippingClassId] : [])),
        );
      }
      shippingMethods = [];
      for (const method of methods) {
        if (method.type === "flat") {
          if (method.flatRateCurrency && method.flatRateCurrency !== currency) {
            unsupportedShippingMethodCount += 1;
            continue;
          }
          const amount = calculateFlatRateShippingAmount(
            {
              flatRateAmountMinor: method.flatRateAmountMinor ?? 0,
              ...(method.flatRateCostExpression
                ? { flatRateCostExpression: method.flatRateCostExpression }
                : null),
              flatRateNoClassAmountMinor: method.flatRateNoClassAmountMinor ?? 0,
              ...(method.flatRateNoClassCostExpression
                ? { flatRateNoClassCostExpression: method.flatRateNoClassCostExpression }
                : null),
              flatRateClassCalculation: method.flatRateClassCalculation ?? "class",
              flatRateClassCosts: method.flatRateClassCosts ?? [],
            },
            shippingClassIds,
            {
              lines: shippingCostLines,
              currency,
              lineCostsAvailable: adjustments.discount === couponDiscount,
            },
          );
          if (amount === null) {
            unsupportedShippingMethodCount += 1;
            continue;
          }
          shippingMethods.push({
            id: method.id,
            name: method.name,
            amount,
            currency: method.flatRateCurrency ?? currency,
          });
          continue;
        }
        if (method.type === "free") {
          if (!method.freeShippingRule) {
            throw unavailableShippingSelection();
          }
          const needsMinimum =
            method.freeShippingRule.freeShippingMinimumAmount > 0 &&
            ["minimum_amount", "either", "both"].includes(
              method.freeShippingRule.freeShippingRequirement,
            );
          if (
            (needsMinimum && !freeShippingThreshold) ||
            !isFreeShippingAvailable(method.freeShippingRule, {
              currency,
              displayedSubtotal: freeShippingThreshold?.displayedSubtotal ?? subtotal,
              discount: adjustments.discount,
              discountTax: freeShippingThreshold?.discountTax ?? 0,
              pricesIncludeTax: freeShippingThreshold?.pricesIncludeTax ?? false,
              couponFreeShipping: coupons.some(({ freeShipping }) => freeShipping),
            })
          ) {
            continue;
          }
          shippingMethods.push({ id: method.id, name: method.name, amount: 0, currency });
          continue;
        }
        if (method.type === "pickup") {
          const amount = pickupShippingAmount(method, currency);
          if (amount === null) {
            unsupportedShippingMethodCount += 1;
            continue;
          }
          shippingMethods.push({
            id: method.id,
            name: method.name,
            amount,
            currency: method.pickupCurrency ?? currency,
            ...(method.pickup ? { pickup: method.pickup } : null),
          });
          continue;
        }
        if (method.type === "weight" && method.weightRate) {
          const amount = weightShippingAmount(
            method.weightRate,
            currency,
            weightUnit,
            shippingCostLines,
          );
          if (amount === null) {
            unsupportedShippingMethodCount += 1;
          } else {
            shippingMethods.push({ id: method.id, name: method.name, amount, currency });
          }
          continue;
        }
        const offer = method.type === "weight" ? hostOffers.get(method.id) : undefined;
        if (offer) {
          shippingMethods.push({
            id: method.id,
            name: method.name,
            amount: offer.amount,
            currency,
          });
        } else {
          unsupportedShippingMethodCount += 1;
        }
      }
    } catch {
      throw unavailableShippingSelection();
    }
    if (shippingMethodRequired && transaction) {
      throw new CmsError(
        "Select an available shipping method before confirming checkout.",
        "CONFLICT",
        {
          reason: "SHIPPING_METHOD_REQUIRED",
        },
      );
    }
  }
  let shippingMethodRevision: number | undefined;
  let selectedShippingTaxStatus: "taxable" | "none" | undefined;
  if (adjustments.shippingMethodId && shippingRequired) {
    let selectedMethod: Awaited<ReturnType<StorageOps["getDocument"]>> | undefined =
      preselectedMethodRecord?.id === adjustments.shippingMethodId
        ? preselectedMethodRecord
        : undefined;
    let method = selectedMethod && preselectedMethod ? preselectedMethod : undefined;
    let methodRevision = preselectedMethodRevision;
    if (!selectedMethod || !method || methodRevision === undefined) {
      try {
        selectedMethodStorage = transaction ?? (await getStorage());
        selectedMethod = await selectedMethodStorage.getDocument(
          shippingMethodCollection.name,
          adjustments.shippingMethodId,
        );
      } catch {
        throw unavailableShippingSelection();
      }
      const parsedMethod =
        selectedMethod && !selectedMethod.deletedAt
          ? selectedShippingMethodSchema.safeParse(selectedMethod.doc)
          : undefined;
      method = parsedMethod?.success ? parsedMethod.data : undefined;
      const parsedRevision = z.int().positive().safeParse(selectedMethod?.doc._revision);
      methodRevision = parsedRevision.success ? parsedRevision.data : undefined;
    }
    if (
      !selectedMethod ||
      selectedMethod.deletedAt ||
      !method ||
      methodRevision === undefined ||
      !method.enabled
    ) {
      throw unavailableShippingSelection();
    }

    selectedShippingTaxStatus = method.taxStatus;

    let zones: Awaited<ReturnType<typeof loadShippingZones>>;
    try {
      selectedMethodStorage ??= transaction ?? (await getStorage());
      const storage = selectedMethodStorage;
      zones = await loadShippingZones(storage);
    } catch {
      throw unavailableShippingSelection();
    }
    if (!zones.some(({ id }) => id === method.zone)) {
      throw unavailableShippingSelection();
    }
    if (cart.checkoutDestination) {
      try {
        const matchedZone = resolveShippingZone({ zones, destination: cart.checkoutDestination });
        const alternative =
          method.type === "pickup" &&
          method.pickupAcrossZones &&
          matchingShippingZones({ zones, destination: cart.checkoutDestination }).some(
            ({ id }) => id === method.zone,
          );
        if ((!matchedZone || matchedZone.id !== method.zone) && !alternative) {
          throw unavailableShippingSelection();
        }
      } catch {
        throw unavailableShippingSelection();
      }
    }

    if (method.type === "flat") {
      if (method.flatRateCurrency && method.flatRateCurrency !== currency) {
        throw unavailableShippingSelection();
      }
      await assertKnownShippingClasses(
        selectedMethodStorage,
        shippingClassIds.flatMap((shippingClassId) => (shippingClassId ? [shippingClassId] : [])),
      );
      const flatRateAmount = calculateFlatRateShippingAmount(
        {
          flatRateAmountMinor: method.flatRateAmountMinor,
          ...(method.flatRateCostExpression
            ? { flatRateCostExpression: method.flatRateCostExpression }
            : null),
          flatRateNoClassAmountMinor: method.flatRateNoClassAmountMinor,
          ...(method.flatRateNoClassCostExpression
            ? { flatRateNoClassCostExpression: method.flatRateNoClassCostExpression }
            : null),
          flatRateClassCalculation: method.flatRateClassCalculation,
          flatRateClassCosts: method.flatRateClassCosts,
        },
        shippingClassIds,
        {
          lines: shippingCostLines,
          currency,
          lineCostsAvailable: adjustments.discount === couponDiscount,
        },
      );
      if (flatRateAmount === null) {
        throw unavailableShippingSelection();
      }
      if (!resolveAdjustments) {
        adjustments = { ...adjustments, shipping: flatRateAmount };
      } else if (adjustments.shipping !== flatRateAmount) {
        throw unavailableShippingSelection();
      }
    } else if (method.type === "pickup") {
      const pickupAmount = pickupShippingAmount(method, currency);
      if (pickupAmount === null) {
        throw unavailableShippingSelection();
      }
      if (!resolveAdjustments) {
        adjustments = { ...adjustments, shipping: pickupAmount };
      } else if (adjustments.shipping !== pickupAmount) {
        throw unavailableShippingSelection();
      }
      adjustments = { ...adjustments, pickup: method.pickup ?? {} };
    } else if (method.type === "weight" && method.weightRate) {
      const amount = weightShippingAmount(
        method.weightRate,
        currency,
        weightUnit,
        shippingCostLines,
      );
      if (amount === null || (resolveAdjustments && adjustments.shipping !== amount)) {
        throw unavailableShippingSelection();
      }
      adjustments = { ...adjustments, shipping: amount };
    } else if (method.type === "weight" && shippingOffers) {
      const offer = hostOffers.get(adjustments.shippingMethodId);
      if (!offer || offer.amount !== adjustments.shipping) {
        throw unavailableShippingSelection();
      }
      selectedHostOfferRevision = offer.revision;
      if (offer.packages) {
        if (
          new Set(offer.packages.map(({ id }) => id)).size !== offer.packages.length ||
          safeSum(offer.packages.map(({ amount }) => amount)) !== offer.amount
        ) {
          throw unavailableShippingSelection();
        }
        adjustments = { ...adjustments, shippingPackages: offer.packages };
      }
    } else if (!resolveAdjustments && method.type !== "free") {
      throw new CmsError("This shipping method requires a host rate resolver.", "CONFLICT", {
        reason: "SHIPPING_METHOD_RATE_UNSUPPORTED",
      });
    }
    shippingMethodRevision = methodRevision;

    if (method.taxStatus === "none") {
      const shippingTax = adjustments.taxBreakdown?.shipping;
      if (
        (adjustments.tax > 0 && !shippingTax) ||
        (shippingTax &&
          (shippingTax.taxAmount !== 0 ||
            shippingTax.taxClass !== null ||
            shippingTax.taxes.length > 0))
      ) {
        throw new CmsError(
          "The selected shipping method does not allow shipping tax.",
          "CONFLICT",
          {
            reason: "SHIPPING_METHOD_TAX_INVALID",
          },
        );
      }
    }

    if (method.type === "free") {
      const freeMethod = freeShippingMethodRuleSchema.safeParse(selectedMethod.doc);
      const needsMinimum =
        freeMethod.success &&
        freeMethod.data.freeShippingMinimumAmount > 0 &&
        ["minimum_amount", "either", "both"].includes(freeMethod.data.freeShippingRequirement);
      if (
        !freeMethod.success ||
        !freeMethod.data.enabled ||
        (needsMinimum && !freeShippingThreshold) ||
        !isFreeShippingAvailable(freeMethod.data, {
          currency,
          displayedSubtotal: freeShippingThreshold?.displayedSubtotal ?? subtotal,
          discount: adjustments.discount,
          discountTax: freeShippingThreshold?.discountTax ?? 0,
          pricesIncludeTax: freeShippingThreshold?.pricesIncludeTax ?? false,
          couponFreeShipping: coupons.some(({ freeShipping }) => freeShipping),
        }) ||
        adjustments.shipping !== 0
      ) {
        throw unavailableShippingSelection();
      }
    }
  }
  let stripeTaxCalculation: StripeTaxEvidence | undefined;
  if (
    taxEnabled.enabled &&
    stripeTax &&
    subtotal + adjustments.shipping - adjustments.discount > 0
  ) {
    if (
      stripeTax.environment !== "test" ||
      marketplace ||
      pointOfSale ||
      adjustments.tax !== 0 ||
      adjustments.taxBreakdown ||
      feeAmount !== 0 ||
      adjustments.discount !== couponDiscount
    ) {
      throw new CmsError("Stripe Tax is unavailable for this checkout configuration.", "CONFLICT", {
        reason: "STRIPE_TAX_CONFIGURATION_UNSUPPORTED",
      });
    }

    const destination =
      stripeTax.addressSource === "shipping" ? cart.checkoutDestination : cart.billingDestination;
    if (destination) {
      const { calculateStripeTax } = await import("./payment-provider/stripe-tax-calculation.ts");
      const result = await calculateStripeTax({
        account: stripeTax.account,
        environment: stripeTax.environment,
        secretKey: process.env.STRIPE_SECRET_KEY ?? "",
        currency,
        includeBreakdown: true,
        addressSource: stripeTax.addressSource,
        address: destination,
        lines: adjustmentItems.map((item) => ({
          reference: item.variantId,
          amount: itemLineSubtotal(item) - (couponDiscountByVariant.get(item.variantId) ?? 0),
          taxCode:
            item.taxStatus === "taxable" ? stripeTax.taxCodeForItem?.(item) : "txcd_00000000",
        })),
        ...(adjustments.shipping > 0
          ? {
              shipping: {
                amount: adjustments.shipping,
                taxCode:
                  selectedShippingTaxStatus === "none"
                    ? "txcd_00000000"
                    : stripeTax.shippingTaxCode,
              },
            }
          : null),
      });
      if (result.status !== "calculated" || !result.breakdown) {
        throw new CmsError("Stripe Tax could not price this destination.", "CONFLICT", {
          reason: "STRIPE_TAX_UNAVAILABLE",
        });
      }
      const rows = new Map(result.breakdown.lines.map((line) => [line.reference, line]));
      const lines = adjustmentItems.map((item) => {
        const row = rows.get(item.variantId);
        if (!row || (item.taxStatus !== "taxable" && row.tax !== 0)) {
          throw new CmsError("Stripe Tax returned an invalid item allocation.", "CONFLICT");
        }
        return {
          variantId: item.variantId,
          taxClass: item.taxClass,
          ...stripeTaxComponentAmounts(row),
        };
      });
      const shipping = result.breakdown.shipping;
      if (selectedShippingTaxStatus === "none" && shipping.tax !== 0) {
        throw new CmsError(
          "Stripe Tax returned tax for a non-taxable shipping method.",
          "CONFLICT",
        );
      }
      adjustments = {
        ...adjustments,
        tax: result.tax,
        taxBreakdown: {
          priceBasis: "exclusive",
          lines,
          shipping: {
            taxClass: shipping.tax > 0 ? "" : null,
            ...stripeTaxComponentAmounts(shipping),
          },
          taxAmount: result.tax,
        },
      };
      stripeTaxCalculation = {
        calculationId: result.calculationId,
        account: result.account,
        environment: result.environment,
        currency: result.currency,
        tax: result.tax,
        amountTotal: result.amountTotal,
        expiresAt: result.expiresAt,
      };
    }
  }
  const inclusiveBreakdown =
    adjustments.taxBreakdown?.priceBasis === "inclusive" ? adjustments.taxBreakdown : undefined;
  const payableTotal = inclusiveBreakdown
    ? inclusiveBreakdown.lines.reduce((total, line) => total + BigInt(line.grossAmount), 0n) +
      BigInt(inclusiveBreakdown.shipping.grossAmount) -
      (BigInt(adjustments.discount) - BigInt(couponDiscount)) +
      BigInt(feeGrossAmount)
    : BigInt(subtotal) +
      BigInt(adjustments.shipping) -
      BigInt(adjustments.discount) +
      BigInt(adjustments.tax) +
      BigInt(feeAmount);
  const payableAmount = Number(payableTotal);
  if (!Number.isSafeInteger(payableAmount) || payableAmount < 0) {
    throw new CmsError("The payable checkout amount is invalid.", "CONFLICT");
  }
  if (marketplace && payableAmount === 0) {
    throw new CmsError(
      "Zero-total marketplace checkout is not supported yet. Use a positive-total order or a non-marketplace checkout.",
      "CONFLICT",
      { reason: "MARKETPLACE_ZERO_TOTAL_UNSUPPORTED" },
    );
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
          defaultVendorFixedCommission: undefined,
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
        marketplaceCouponOwners &&
        (marketplaceCouponOwners.marketplaceId !== resolved.marketplaceId ||
          resolved.lines.some(
            (line) => marketplaceCouponOwners.owners.get(line.variantId) !== line.sellerId,
          ))
      ) {
        throw new Error("Marketplace ownership changed during coupon pricing");
      }
      const discounts = marketplaceCouponOwners
        ? [...couponDiscountByVariant].flatMap(([lineId, amount], index) =>
            amount > 0
              ? [
                  {
                    id: `coupon-line-${index}`,
                    amount,
                    eligibleLineIds: [lineId],
                    ...(marketplaceCouponOwners.owners.get(lineId)
                      ? { sellerFunded: true as const }
                      : null),
                  },
                ]
              : [],
          )
        : resolved.discounts;
      if (
        lineOwners.size !== items.length ||
        resolved.lines.length !== items.length ||
        items.some((item) => !lineOwners.has(item.variantId)) ||
        discounts.reduce((total, discount) => total + BigInt(discount.amount), 0n) !==
          BigInt(adjustments.discount)
      ) {
        throw new Error("Marketplace allocation does not match the quote");
      }
      const shippableIds = new Set(
        adjustmentItems
          .filter(({ requiresShipping }) => requiresShipping)
          .map(({ variantId }) => variantId),
      );
      let shippingAllocations:
        | ReturnType<typeof verifyMarketplaceShippingPackages>["allocations"]
        | undefined;
      let shippingTaxAllocations: ReturnType<
        typeof verifyMarketplaceShippingPackages
      >["taxAllocations"] = [];
      const shippingTax = adjustments.taxBreakdown?.shipping.taxAmount ?? 0;
      if (
        marketplaceFreeShippingSellerIds.size ||
        (marketplace.allocateSellerShipping && shippableIds.size) ||
        (marketplace.allocateSellerTax &&
          (shippingTax > 0 ||
            marketplaceShippingPackages?.some(({ taxAmount }) => (taxAmount ?? 0) > 0)))
      ) {
        const verified = verifyMarketplaceShippingPackages({
          owners: new Map(resolved.lines.map((line) => [line.variantId, line.sellerId])),
          sellerIds: marketplaceFreeShippingSellerIds,
          shippableIds,
          packages: marketplaceShippingPackages,
          shipping: adjustments.shipping,
        });
        if (
          adjustments.shippingPackages &&
          JSON.stringify(adjustments.shippingPackages) !== JSON.stringify(verified.packages)
        ) {
          throw unavailableShippingSelection();
        }
        adjustments = { ...adjustments, shippingPackages: verified.packages };
        shippingTaxAllocations = verified.taxAllocations;
        if (marketplace.allocateSellerShipping) {
          shippingAllocations = verified.allocations;
        }
      }
      let taxAllocations:
        | Array<{ componentId: string; sellerId?: string; amount: number }>
        | undefined;
      if (
        marketplace.allocateSellerTax &&
        safeSum(shippingTaxAllocations.map(({ amount }) => amount)) !== shippingTax
      ) {
        throw new Error("Seller shipping tax allocation does not match the checkout breakdown");
      }
      const { tax: settlementTax, inclusivePriceAdjustments } = marketplaceQuoteTax(adjustments);
      if (marketplace.allocateSellerTax && settlementTax > 0) {
        const breakdown = adjustments.taxBreakdown;
        if (!breakdown || (shippingTax > 0 && !shippingAllocations)) {
          throw new Error("Seller tax allocation requires a reconciled checkout breakdown");
        }
        taxAllocations = [
          ...(inclusiveBreakdown ? [] : breakdown.lines).map(({ variantId, taxAmount }) => {
            const sellerId = lineOwners.get(variantId)?.sellerId;
            return {
              componentId: `item:${variantId}`,
              ...(sellerId ? { sellerId } : null),
              amount: taxAmount,
            };
          }),
          ...shippingTaxAllocations.filter(({ amount }) => amount > 0),
        ];
      }
      marketplaceAllocation = createMarketplaceAllocation({
        currency,
        marketplaceId: resolved.marketplaceId,
        policyRevision: resolved.policyRevision,
        defaultCommissionBps: resolved.defaultCommissionBps,
        ...(resolved.defaultVendorFixedCommission
          ? { defaultVendorFixedCommission: resolved.defaultVendorFixedCommission }
          : null),
        feeBearer: resolved.feeBearer,
        routing: resolved.routing,
        shipping: adjustments.shipping,
        ...(shippingAllocations ? { shippingAllocations } : null),
        tax: settlementTax,
        ...(inclusivePriceAdjustments?.length ? { inclusivePriceAdjustments } : null),
        ...(taxAllocations ? { taxAllocations } : null),
        payableAmount,
        discounts,
        lines: items.map((item) => {
          const owner = lineOwners.get(item.variantId);
          return {
            id: item.variantId,
            sellerId: owner?.sellerId,
            ...(owner?.productVendorFixedCommission
              ? { vendorFixedCommission: owner.productVendorFixedCommission }
              : { commissionBps: owner?.productCommissionBps ?? owner?.commissionBps }),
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
        ...(pointOfSale ? ["point_of_sale"] : []),
        ...(customAmounts ? [customAmounts.version] : []),
        ...(couponShopper ? [[couponShopper.key, couponShopper.billingEmail ?? null]] : []),
        ...(stripeTax
          ? [
              stripeTax.account,
              stripeTax.environment,
              stripeTax.addressSource,
              Boolean(stripeTaxCalculation),
            ]
          : []),
        cart.revision,
        items,
        downloadSnapshot,
        adjustmentItems,
        adjustments,
        payableAmount,
        [taxEnabled.enabled, taxEnabled.revision],
        ...(adjustmentVersion ? [adjustmentVersion] : []),
        ...(selectedHostOfferRevision ? [selectedHostOfferRevision] : []),
        ...(freeShippingThreshold ? [freeShippingThreshold] : []),
        ...(shippingMethodRevision ? [shippingMethodRevision] : []),
        ...(shippingTaxClassConfiguration ? [shippingTaxClassConfiguration.version] : []),
        shippingMethods,
        unsupportedShippingMethodCount,
        ...(couponPricing ? [couponPricing.version] : []),
        ...(coupons.length > 0
          ? [
              coupons,
              selections.map(({ productCategoryIds, productBrandIds }) => ({
                productCategoryIds,
                productBrandIds,
              })),
            ]
          : []),
        selections.map(({ inventory }) => inventory === null),
        selections.map(({ backorders }) => backorders),
        shopperItems.map((item) => item.backorderNotice === true),
        validationVersions,
        ...(marketplaceAllocation ? [marketplaceAllocation] : []),
      ]),
    )
    .digest("hex");
  return {
    quote: {
      version,
      currency,
      items: shopperItems,
      subtotal,
      priceChanges,
      adjustments,
      payableAmount,
      shippingRequired,
      ...(shippingRequired && !adjustments.pickup && cart.checkoutDestination
        ? { acceptsShippingStreet: true as const }
        : null),
      ...(shippingMethodRequired ? { shippingMethodRequired: true } : null),
      ...(cart.checkoutDestination ? { shippingMethods, unsupportedShippingMethodCount } : null),
      ...(coupons.length > 0 ? { coupons } : null),
      ...(coupons.length === 1 ? { coupon: coupons[0] } : null),
    },
    stripeTaxCalculation,
    ...(couponShopper ? { couponShopperKey: couponShopper.key } : null),
    inventory: new Map(selections.map(({ item, inventory }) => [item.variantId, inventory])),
    stockProductIds: new Map(
      selections.flatMap(({ item, stockProductId }) =>
        stockProductId ? [[item.variantId, stockProductId] as const] : [],
      ),
    ),
    backorders: new Map(selections.map(({ item, backorders }) => [item.variantId, backorders])),
    downloadSnapshot,
    marketplaceAllocation,
  };
}

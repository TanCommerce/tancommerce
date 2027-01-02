import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  checkoutAttemptCollection,
  couponCollection,
  storeSettingsCollection,
} from "./collections/index.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";
import { isValidCouponBillingEmailPattern, matchesCouponBillingEmail } from "./coupon-email.ts";
import { cartId, loadConfiguredCatalogSelection, updateCartCoupons } from "./cart-store.ts";
import { itemLineSubtotal, priceConfiguredItem } from "./item-pricing.ts";
import type { CommerceItemPricingExtension } from "./types.ts";
import type {
  CartItem,
  CheckoutCoupon,
  CheckoutCouponPricingResolver,
  MarketplaceCheckoutConfig,
} from "./types.ts";

type CouponItem = CartItem & {
  lineSubtotal: number;
  productCategoryIds: ReadonlyArray<string>;
  productBrandIds: ReadonlyArray<string>;
  onSale: boolean;
};

const marketplaceIdentity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const blankSellerCouponScope = z.strictObject({
  marketplaceId: z.literal("").nullish(),
  sellerId: z.literal("").nullish(),
});
const sellerCouponScope = z.strictObject({
  marketplaceId: marketplaceIdentity,
  sellerId: marketplaceIdentity,
});
const marketplaceCouponOwnersSchema = z.strictObject({
  marketplaceId: marketplaceIdentity,
  lines: z.array(
    z.strictObject({ variantId: marketplaceIdentity, sellerId: marketplaceIdentity.optional() }),
  ),
});

type MarketplaceCouponOwners = {
  marketplaceId: string;
  owners: ReadonlyMap<string, string | undefined>;
  sellerFreeShipping: boolean;
};

export async function loadMarketplaceCouponOwners(
  marketplace: MarketplaceCheckoutConfig,
  request: Request | undefined,
  items: ReadonlyArray<CartItem>,
): Promise<MarketplaceCouponOwners> {
  if (!marketplace.resolveCouponOwners || !request) {
    throw new CmsError("Marketplace coupons are unavailable for this checkout.", "CONFLICT", {
      reason: "COUPON_MARKETPLACE_UNSUPPORTED",
    });
  }
  try {
    const data = marketplaceCouponOwnersSchema.parse(
      await marketplace.resolveCouponOwners({ request, items: items.map((item) => ({ ...item })) }),
    );
    const owners = new Map(data.lines.map(({ variantId, sellerId }) => [variantId, sellerId]));
    if (
      data.lines.length !== items.length ||
      owners.size !== items.length ||
      items.some((item) => !owners.has(item.variantId))
    ) {
      throw new Error("Marketplace coupon ownership did not cover the cart.");
    }
    return {
      marketplaceId: data.marketplaceId,
      owners,
      sellerFreeShipping: marketplace.sellerFreeShipping === true,
    };
  } catch {
    throw genericCouponError();
  }
}

const couponRuleSchema = z
  .object({
    code: z.string().min(1).max(64),
    status: z.enum(["active", "disabled", "expired"]).default("active"),
    marketplaceSeller: z.preprocess(
      (value) =>
        value === null || blankSellerCouponScope.safeParse(value).success ? undefined : value,
      sellerCouponScope.optional(),
    ),
    discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
    amount: z.number().int().nonnegative().safe(),
    freeShipping: z.boolean().default(false),
    currency: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
    startsAt: z.preprocess(
      (value) => (value === "" || value === null ? undefined : value),
      z.string().optional(),
    ),
    expiresAt: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
    includedProductIds: z.array(z.string().min(1)).default([]),
    excludedProductIds: z.array(z.string().min(1)).default([]),
    variantRestrictions: z
      .object({
        includedVariantIds: z.array(z.string().min(1)).default([]),
        excludedVariantIds: z.array(z.string().min(1)).default([]),
      })
      .default({ includedVariantIds: [], excludedVariantIds: [] }),
    includedCategoryIds: z.array(z.string().min(1)).default([]),
    excludedCategoryIds: z.array(z.string().min(1)).default([]),
    includedBrandIds: z.array(z.string().min(1)).default([]),
    excludedBrandIds: z.array(z.string().min(1)).default([]),
    excludeSaleItems: z.boolean().default(false),
    allowedBillingEmails: z
      .array(z.object({ email: z.string().trim().max(254) }))
      .default([])
      .superRefine((entries, context) => {
        entries.forEach(({ email }, index) => {
          if (!isValidCouponBillingEmailPattern(email)) {
            context.addIssue({
              code: "custom",
              path: [index, "email"],
              message: "Enter a valid email address or asterisk wildcard pattern.",
            });
          }
        });
      }),
    minimumSpendAmount: z
      .preprocess(
        (value) => (value === "" ? undefined : value),
        z.number().int().nonnegative().safe(),
      )
      .default(0),
    maximumSpendAmount: z
      .preprocess(
        (value) => (value === "" ? undefined : value),
        z.number().int().nonnegative().safe(),
      )
      .default(0),
    usageLimit: z.number().int().nonnegative().safe().default(0),
    usageLimitPerUser: z.number().int().nonnegative().safe().default(0),
    individualUse: z.boolean().default(false),
    limitUsageToItems: z.number().int().nonnegative().safe().default(0),
  })
  .superRefine((coupon, context) => {
    if (coupon.amount === 0 && !coupon.freeShipping) {
      context.addIssue({
        code: "custom",
        path: ["amount"],
        message: "A zero-amount coupon must allow free shipping.",
      });
    }
    if (coupon.maximumSpendAmount > 0 && coupon.minimumSpendAmount > coupon.maximumSpendAmount) {
      context.addIssue({
        code: "custom",
        path: ["maximumSpendAmount"],
        message: "Minimum spend cannot exceed maximum spend.",
      });
    }
  });

const genericCouponError = () =>
  new CmsError("This coupon could not be applied to your cart.", "CONFLICT", {
    reason: "COUPON_UNAVAILABLE",
  });

function couponIsOutsideSchedule(
  startsAt: string | undefined,
  expiresAt: string | undefined,
  now: number,
) {
  const start = startsAt === undefined ? undefined : Date.parse(startsAt);
  const expiration = expiresAt === undefined ? undefined : Date.parse(expiresAt);
  return (
    (start !== undefined && (!Number.isFinite(start) || now < start)) ||
    (expiration !== undefined &&
      (!Number.isFinite(expiration) || Math.floor(now / 1000) > Math.floor(expiration / 1000))) ||
    (start !== undefined && expiration !== undefined && start > expiration)
  );
}

const couponCalculationModeSchema = z.enum(["independent", "sequential"]);
const couponCalculationSettingId = "coupon-calculation";
const couponCalculationSettingKey = "coupon_calculation";
const couponEnabledSettingId = "coupon-enabled";
const couponEnabledSettingKey = "coupon_enabled";

type CouponCalculationMode = z.infer<typeof couponCalculationModeSchema>;

export async function loadCouponCalculationMode(
  transaction?: StorageOps,
): Promise<{ mode: CouponCalculationMode; revision: number }> {
  let storage: StorageOps;
  try {
    storage = transaction ?? (await getStorage());
  } catch {
    throw new CmsError("Coupon calculation settings are unavailable.", "INTERNAL");
  }

  let setting: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    setting = await storage.getDocument(storeSettingsCollection.name, couponCalculationSettingId);
  } catch {
    throw new CmsError("Coupon calculation settings are unavailable.", "INTERNAL");
  }
  if (!setting || setting.deletedAt) {
    return { mode: "independent", revision: 0 };
  }

  const parsed = z
    .object({ key: z.literal(couponCalculationSettingKey), valueJson: couponCalculationModeSchema })
    .safeParse(setting.doc);
  const revision = z.int().nonnegative().safeParse(setting.doc._revision);
  if (!parsed.success || !revision.success) {
    throw new CmsError("Coupon calculation settings are invalid.", "CONFLICT", {
      reason: "COUPON_CALCULATION_SETTINGS_INVALID",
    });
  }
  return { mode: parsed.data.valueJson, revision: revision.data };
}

export async function loadCouponEnabled(transaction?: StorageOps): Promise<{
  enabled: boolean;
  revision: number;
}> {
  let storage: StorageOps;
  try {
    storage = transaction ?? (await getStorage());
  } catch {
    throw new CmsError("Coupon settings are unavailable.", "INTERNAL");
  }

  let setting: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    setting = await storage.getDocument(storeSettingsCollection.name, couponEnabledSettingId);
  } catch {
    throw new CmsError("Coupon settings are unavailable.", "INTERNAL");
  }
  if (!setting || setting.deletedAt) {
    return { enabled: true, revision: 0 };
  }

  const parsed = z
    .object({ key: z.literal(couponEnabledSettingKey), valueJson: z.enum(["yes", "no"]) })
    .safeParse(setting.doc);
  const revision = z.int().nonnegative().safeParse(setting.doc._revision);
  if (!parsed.success || !revision.success) {
    throw new CmsError("Coupon settings are invalid.", "CONFLICT", {
      reason: "COUPON_SETTINGS_INVALID",
    });
  }
  return { enabled: parsed.data.valueJson === "yes", revision: revision.data };
}

function cartMerchandiseSubtotal(items: ReadonlyArray<CouponItem>) {
  const subtotal = items.reduce((total, item) => total + BigInt(item.lineSubtotal), 0n);
  if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw genericCouponError();
  }
  return subtotal;
}

async function assertCouponUsageAvailable(
  coupon: { code: string; usageLimit: number; usageLimitPerUser: number },
  transaction?: StorageOps,
  shopperKey?: string,
) {
  if (coupon.usageLimit === 0 && coupon.usageLimitPerUser === 0) {
    return;
  }
  if (coupon.usageLimitPerUser > 0 && !shopperKey) {
    throw genericCouponError();
  }
  const storage = transaction ?? (await getStorage());
  const reservations = await storage.queryDocuments({
    collections: [checkoutAttemptCollection.name],
    where: [
      {
        or: [
          { field: "couponCode", value: coupon.code, scalar: true },
          { field: "couponCodes", value: coupon.code },
        ],
      },
    ],
  });
  const now = Date.now();
  const uses = reservations.items.filter(
    ({ doc }) =>
      doc.reservationState === "consumed" ||
      (doc.reservationState === "held" && typeof doc.expiresAt === "number" && doc.expiresAt > now),
  ).length;
  const shopperUses = shopperKey
    ? reservations.items.filter(
        ({ doc }) =>
          doc.couponUserKey === shopperKey &&
          (doc.reservationState === "consumed" ||
            (doc.reservationState === "held" &&
              typeof doc.expiresAt === "number" &&
              doc.expiresAt > now)),
      ).length
    : 0;
  if (
    (coupon.usageLimit > 0 && uses >= coupon.usageLimit) ||
    (coupon.usageLimitPerUser > 0 && shopperUses >= coupon.usageLimitPerUser)
  ) {
    throw genericCouponError();
  }
}

function requireCouponCode(value: string) {
  const code = normalizeCouponCode(value);
  if (!isValidCouponCode(code)) {
    throw genericCouponError();
  }
  return code;
}

function fixedCartLineDiscounts(
  items: ReadonlyArray<CouponItem>,
  requestedAmount: number,
  availableAmounts?: ReadonlyMap<string, bigint>,
): Array<{ variantId: string; amount: number }> {
  const safeLineSubtotals = items.map((item) => {
    const original = BigInt(item.lineSubtotal);
    const available = availableAmounts?.get(item.variantId) ?? original;
    if (available < 0n || available > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw genericCouponError();
    }
    return available;
  });
  const discounts = items.map(() => 0n);
  let remaining = BigInt(requestedAmount);

  while (remaining > 0n) {
    const eligibleIndexes = safeLineSubtotals.flatMap((subtotal, index) =>
      subtotal > (discounts[index] ?? 0n) ? [index] : [],
    );
    const itemCount = eligibleIndexes.reduce(
      (total, index) => total + BigInt(items[index]?.quantity ?? 0),
      0n,
    );
    if (itemCount === 0n) {
      break;
    }

    const perItem = remaining / itemCount;
    if (perItem > 0n) {
      let applied = 0n;
      for (const index of eligibleIndexes) {
        const item = items[index];
        const subtotal = safeLineSubtotals[index];
        const current = discounts[index];
        if (!item || subtotal === undefined || current === undefined) {
          continue;
        }
        const requested = perItem * BigInt(item.quantity);
        const available = subtotal - current;
        const amount = requested < available ? requested : available;
        discounts[index] = current + amount;
        applied += amount;
      }
      if (applied === 0n) {
        break;
      }
      remaining -= applied;
      continue;
    }

    for (const index of eligibleIndexes) {
      const item = items[index];
      const subtotal = safeLineSubtotals[index];
      if (!item || subtotal === undefined) {
        continue;
      }
      for (let quantity = 0; quantity < item.quantity && remaining > 0n; quantity++) {
        const current = discounts[index] ?? 0n;
        if (current < subtotal) {
          discounts[index] = current + 1n;
          remaining--;
        }
      }
      if (remaining === 0n) {
        break;
      }
    }
  }

  return items.map(({ variantId }, index) => ({
    variantId,
    amount: Number(discounts[index] ?? 0n),
  }));
}

type CouponBasis = { numerator: bigint; denominator: bigint };

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
}

function addCouponBasis(total: CouponBasis, line: CouponBasis): CouponBasis {
  const commonDenominator = greatestCommonDivisor(total.denominator, line.denominator);
  const numerator =
    total.numerator * (line.denominator / commonDenominator) +
    line.numerator * (total.denominator / commonDenominator);
  const denominator = (total.denominator / commonDenominator) * line.denominator;
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function roundCouponHalfDown(value: CouponBasis): bigint {
  const whole = value.numerator / value.denominator;
  const remainder = value.numerator % value.denominator;
  return remainder * 2n > value.denominator ? whole + 1n : whole;
}

function wooOrderedCouponItems(items: ReadonlyArray<CouponItem>): Array<CouponItem> {
  return [...items].sort((left, right) => {
    const leftValue = BigInt(left.lineSubtotal) * BigInt(right.quantity);
    const rightValue = BigInt(right.lineSubtotal) * BigInt(left.quantity);
    return leftValue === rightValue ? 0 : leftValue > rightValue ? -1 : 1;
  });
}

function applyPercentageCouponRemainder(
  items: ReadonlyArray<CouponItem>,
  availableAmounts: ReadonlyMap<string, bigint>,
  selectedQuantities: ReadonlyMap<string, number>,
  discountByVariant: Map<string, bigint>,
  amountBasisPoints: number,
  mode: CouponCalculationMode,
) {
  let cartBasis: CouponBasis = { numerator: 0n, denominator: 1n };
  let allocated = 0n;
  for (const item of items) {
    const selectedQuantity = selectedQuantities.get(item.variantId) ?? 0;
    if (selectedQuantity === 0) {
      continue;
    }
    const available = availableAmounts.get(item.variantId) ?? 0n;
    const quantity = BigInt(item.quantity);
    const selected = BigInt(selectedQuantity);
    const lineBasis =
      mode === "sequential"
        ? { numerator: available * selected, denominator: quantity }
        : { numerator: BigInt(item.lineSubtotal) * selected, denominator: quantity };
    cartBasis = addCouponBasis(cartBasis, lineBasis);
    allocated += discountByVariant.get(item.variantId) ?? 0n;
  }

  const target = roundCouponHalfDown({
    numerator: cartBasis.numerator * BigInt(amountBasisPoints),
    denominator: cartBasis.denominator * 10_000n,
  });
  let remainder = target - allocated;
  for (const item of items) {
    if (remainder <= 0n) {
      break;
    }
    const available = availableAmounts.get(item.variantId) ?? 0n;
    let discount = discountByVariant.get(item.variantId) ?? 0n;
    for (let quantity = 0; quantity < item.quantity && remainder > 0n; quantity++) {
      if (discount < available) {
        discount++;
        remainder--;
      }
    }
    discountByVariant.set(item.variantId, discount);
  }
}

async function findCoupon(code: string, transaction?: StorageOps) {
  const storage = transaction ?? (await getStorage());
  const matches = await storage.queryDocuments({
    collections: [couponCollection.name],
    where: [{ field: "code", value: code, scalar: true }],
    limit: 2,
  });
  if (matches.items.length !== 1) {
    throw genericCouponError();
  }
  const match = matches.items[0];
  if (!match) {
    throw genericCouponError();
  }
  const current = transaction
    ? await transaction.getDocument(couponCollection.name, match.id)
    : match;
  if (!current || current.deletedAt) {
    throw genericCouponError();
  }
  const parsed = couponRuleSchema.safeParse(current.doc);
  const ruleRevision = current.doc._revision;
  if (
    !parsed.success ||
    typeof ruleRevision !== "number" ||
    !Number.isSafeInteger(ruleRevision) ||
    parsed.data.code !== code ||
    parsed.data.status !== "active" ||
    (parsed.data.discountType === "percent" && parsed.data.amount > 10_000) ||
    couponIsOutsideSchedule(parsed.data.startsAt, parsed.data.expiresAt, Date.now())
  ) {
    throw genericCouponError();
  }
  return { id: current.id, ...parsed.data, ruleRevision };
}

/** Serialize coupon usage checks across checkouts, including carts with disjoint stock. */
export async function lockCheckoutCoupons(codes: ReadonlyArray<string>, transaction: StorageOps) {
  if (codes.length === 0) {
    return;
  }
  const ids: Array<string> = [];
  for (const code of new Set(codes.map(requireCouponCode))) {
    const matches = await transaction.queryDocuments({
      collections: [couponCollection.name],
      where: [{ field: "code", value: code, scalar: true }],
      limit: 2,
    });
    const match = matches.items[0];
    if (matches.items.length !== 1 || !match) {
      throw genericCouponError();
    }
    ids.push(match.id);
  }
  await transaction.getDocuments(couponCollection.name, ids.sort());
}

/** POS quotes have no verified shopper identity for per-user or email-restricted coupons. */
export async function assertPosCoupons(codes: ReadonlyArray<string>, transaction?: StorageOps) {
  for (const rawCode of codes) {
    const coupon = await findCoupon(requireCouponCode(rawCode), transaction);
    if (coupon.usageLimitPerUser > 0 || coupon.allowedBillingEmails.length > 0) {
      throw new CmsError("This coupon requires a verified shopper identity at POS.", "CONFLICT", {
        reason: "POS_COUPON_IDENTITY_REQUIRED",
      });
    }
  }
}

/** Re-check private billing-email restrictions before creating a payment-provider session. */
export async function assertCouponBillingEmail(
  codes: ReadonlyArray<string>,
  billingEmail: string | undefined,
  transaction?: StorageOps,
) {
  for (const rawCode of codes) {
    const coupon = await findCoupon(requireCouponCode(rawCode), transaction);
    if (
      !matchesCouponBillingEmail(
        billingEmail,
        coupon.allowedBillingEmails.map(({ email }) => email),
      )
    ) {
      throw genericCouponError();
    }
  }
}

async function calculateCouponRule(
  code: string,
  coupon: Awaited<ReturnType<typeof findCoupon>>,
  items: ReadonlyArray<CouponItem>,
  currency: string,
  transaction: StorageOps | undefined,
  shopperKey: string | undefined,
  previousDiscounts: ReadonlyMap<string, number>,
  calculationPolicy: {
    mode: CouponCalculationMode;
    revision: number;
    order: number;
  },
): Promise<CheckoutCoupon> {
  await assertCouponUsageAvailable(coupon, transaction, shopperKey);
  if (coupon.excludeSaleItems && items.some((item) => item.onSale)) {
    throw genericCouponError();
  }
  const subtotal = cartMerchandiseSubtotal(items);
  const availableAmounts = new Map(
    items.map((item) => {
      const original = BigInt(item.lineSubtotal);
      const previous = BigInt(previousDiscounts.get(item.variantId) ?? 0);
      if (previous < 0n || previous > original) {
        throw genericCouponError();
      }
      return [item.variantId, original - previous] as const;
    }),
  );
  const itemsWithRemainingPrice = items.filter(
    (item) => (availableAmounts.get(item.variantId) ?? 0n) > 0n,
  );
  const hasSpendLimit = coupon.minimumSpendAmount > 0 || coupon.maximumSpendAmount > 0;
  if (
    (((coupon.discountType !== "percent" && coupon.amount > 0) || hasSpendLimit) &&
      coupon.currency !== currency) ||
    (coupon.discountType !== "percent" && coupon.amount <= 0 && !coupon.freeShipping) ||
    (coupon.minimumSpendAmount > 0 && subtotal < BigInt(coupon.minimumSpendAmount)) ||
    (coupon.maximumSpendAmount > 0 && subtotal > BigInt(coupon.maximumSpendAmount))
  ) {
    throw genericCouponError();
  }

  const matchesProduct = (item: CouponItem, ids: ReadonlyArray<string>) =>
    ids.includes(item.productId);
  const matchesVariant = (item: CouponItem, ids: ReadonlyArray<string>) =>
    ids.includes(item.variantId);
  const includedVariantIds = coupon.variantRestrictions.includedVariantIds;
  const excludedVariantIds = coupon.variantRestrictions.excludedVariantIds;
  const matchesCategory = (item: CouponItem, ids: ReadonlyArray<string>) =>
    item.productCategoryIds.some((id) => ids.includes(id));
  const matchesBrand = (item: CouponItem, ids: ReadonlyArray<string>) =>
    item.productBrandIds.some((id) => ids.includes(id));
  if (
    (coupon.includedProductIds.length > 0 &&
      !items.some((item) => matchesProduct(item, coupon.includedProductIds))) ||
    (includedVariantIds.length > 0 &&
      !items.some((item) => matchesVariant(item, includedVariantIds))) ||
    (coupon.includedCategoryIds.length > 0 &&
      !items.some((item) => matchesCategory(item, coupon.includedCategoryIds))) ||
    (coupon.includedBrandIds.length > 0 &&
      !items.some((item) => matchesBrand(item, coupon.includedBrandIds)))
  ) {
    throw genericCouponError();
  }

  const restrictedCartCoupon = coupon.discountType === "fixed_cart";
  if (
    restrictedCartCoupon &&
    items.some(
      (item) =>
        matchesProduct(item, coupon.excludedProductIds) ||
        matchesVariant(item, excludedVariantIds) ||
        matchesCategory(item, coupon.excludedCategoryIds) ||
        matchesBrand(item, coupon.excludedBrandIds),
    )
  ) {
    throw genericCouponError();
  }

  const hasIncludedProducts = coupon.includedProductIds.length > 0;
  const hasIncludedVariants = includedVariantIds.length > 0;
  const hasIncludedCategories = coupon.includedCategoryIds.length > 0;
  const hasIncludedBrands = coupon.includedBrandIds.length > 0;
  const eligibleItems = restrictedCartCoupon
    ? itemsWithRemainingPrice
    : itemsWithRemainingPrice.filter((item) => {
        const hasAnyCatalogInclusion =
          hasIncludedProducts || hasIncludedVariants || hasIncludedCategories;
        const includedByCatalog =
          !hasAnyCatalogInclusion ||
          (hasIncludedProducts && matchesProduct(item, coupon.includedProductIds)) ||
          (hasIncludedVariants && matchesVariant(item, includedVariantIds)) ||
          (hasIncludedCategories && matchesCategory(item, coupon.includedCategoryIds));
        const includedByBrand = !hasIncludedBrands || matchesBrand(item, coupon.includedBrandIds);
        const included = includedByCatalog && includedByBrand;
        const excluded =
          matchesProduct(item, coupon.excludedProductIds) ||
          matchesVariant(item, excludedVariantIds) ||
          matchesCategory(item, coupon.excludedCategoryIds) ||
          matchesBrand(item, coupon.excludedBrandIds);
        return included && !excluded;
      });
  if (!restrictedCartCoupon && eligibleItems.length === 0) {
    throw genericCouponError();
  }
  const orderedEligibleItems = wooOrderedCouponItems(eligibleItems);
  let remainingItemLimit = coupon.limitUsageToItems;
  const hasItemLimit = coupon.discountType !== "fixed_cart" && remainingItemLimit > 0;
  const selectedQuantities = new Map<string, number>();
  const discountByVariant = new Map<string, bigint>();

  for (const item of orderedEligibleItems) {
    const discountedQuantity = hasItemLimit
      ? Math.min(item.quantity, remainingItemLimit)
      : item.quantity;
    if (hasItemLimit) {
      remainingItemLimit -= discountedQuantity;
    }
    selectedQuantities.set(item.variantId, discountedQuantity);
    const originalLineSubtotal = BigInt(item.lineSubtotal);
    const availableLineSubtotal = availableAmounts.get(item.variantId) ?? 0n;
    const quantity = BigInt(item.quantity);
    const selectedQuantity = BigInt(discountedQuantity);
    const availablePerItem = availableLineSubtotal / quantity;
    const availableRemainder = availableLineSubtotal % quantity;
    const availableToDiscount =
      availablePerItem * selectedQuantity +
      (availableRemainder < selectedQuantity ? availableRemainder : selectedQuantity);
    if (
      originalLineSubtotal > BigInt(Number.MAX_SAFE_INTEGER) ||
      availableToDiscount > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      throw genericCouponError();
    }
    let amount = 0n;
    if (coupon.discountType === "percent") {
      const basisNumerator =
        calculationPolicy.mode === "sequential"
          ? availableLineSubtotal * selectedQuantity
          : originalLineSubtotal * selectedQuantity;
      const basisDenominator = quantity;
      const requested = (basisNumerator * BigInt(coupon.amount)) / (basisDenominator * 10_000n);
      amount = requested < availableLineSubtotal ? requested : availableLineSubtotal;
    } else if (coupon.discountType === "fixed_product") {
      const requested = BigInt(coupon.amount) * BigInt(discountedQuantity);
      amount = requested < availableToDiscount ? requested : availableToDiscount;
    }
    discountByVariant.set(item.variantId, amount);
  }

  if (coupon.discountType === "percent") {
    applyPercentageCouponRemainder(
      orderedEligibleItems,
      availableAmounts,
      selectedQuantities,
      discountByVariant,
      coupon.amount,
      calculationPolicy.mode,
    );
  }

  const allocated =
    coupon.discountType === "fixed_cart"
      ? fixedCartLineDiscounts(orderedEligibleItems, coupon.amount, availableAmounts)
      : orderedEligibleItems.map(({ variantId }) => ({
          variantId,
          amount: Number(discountByVariant.get(variantId) ?? 0n),
        }));
  const allocatedByVariant = new Map(allocated.map(({ variantId, amount }) => [variantId, amount]));
  const reconciled = items.map(({ variantId }) => ({
    variantId,
    amount: allocatedByVariant.get(variantId) ?? 0,
  }));
  const discount = reconciled.reduce((total, line) => total + line.amount, 0);
  if (!Number.isSafeInteger(discount)) {
    throw genericCouponError();
  }
  return {
    couponId: coupon.id,
    code,
    discountType: coupon.discountType,
    discount,
    lineDiscounts: reconciled,
    ruleRevision: coupon.ruleRevision,
    freeShipping: coupon.freeShipping,
    calculationMode: calculationPolicy.mode,
    calculationPolicyRevision: calculationPolicy.revision,
    calculationOrder: calculationPolicy.order,
  };
}

export async function calculateCoupons(
  rawCodes: ReadonlyArray<string>,
  items: ReadonlyArray<CouponItem>,
  currency: string,
  transaction?: StorageOps,
  shopperKey?: string,
  marketplace?: MarketplaceCouponOwners,
): Promise<Array<CheckoutCoupon & { sellerFreeShippingId?: string }>> {
  const codes = rawCodes.map(requireCouponCode);
  if (new Set(codes).size !== codes.length) {
    throw genericCouponError();
  }
  const couponEnabled = codes.length > 0 ? await loadCouponEnabled(transaction) : null;
  if (couponEnabled && !couponEnabled.enabled) {
    throw genericCouponError();
  }

  const prepared: Array<{
    code: string;
    coupon: Awaited<ReturnType<typeof findCoupon>>;
    position: number;
  }> = [];
  let existingIndividualUse = false;
  for (const [position, code] of codes.entries()) {
    const coupon = await findCoupon(code, transaction);
    if ((existingIndividualUse || coupon.individualUse) && codes.length > 1) {
      throw genericCouponError();
    }
    prepared.push({ code, coupon, position });
    existingIndividualUse ||= coupon.individualUse;
  }

  const configuredPolicy =
    prepared.length > 1
      ? await loadCouponCalculationMode(transaction)
      : { mode: "independent" as const, revision: 0 };
  const sortOrder = { fixed_product: 1, percent: 2, fixed_cart: 3 } as const;
  prepared.sort((left, right) => {
    const typeOrder = sortOrder[left.coupon.discountType] - sortOrder[right.coupon.discountType];
    if (typeOrder !== 0) {
      return typeOrder;
    }
    if (left.coupon.limitUsageToItems !== right.coupon.limitUsageToItems) {
      return left.coupon.limitUsageToItems - right.coupon.limitUsageToItems;
    }
    if (configuredPolicy.mode === "sequential" && left.position !== right.position) {
      return left.position - right.position;
    }
    if (left.coupon.amount !== right.coupon.amount) {
      return left.coupon.amount - right.coupon.amount;
    }
    if (left.coupon.id === right.coupon.id) {
      return 0;
    }
    return left.coupon.id < right.coupon.id ? 1 : -1;
  });

  const applied: Array<{
    position: number;
    coupon: CheckoutCoupon & { sellerFreeShippingId?: string };
  }> = [];
  const discountsByVariant = new Map<string, number>();
  for (const [order, { code, coupon, position }] of prepared.entries()) {
    const seller = coupon.marketplaceSeller;
    if (
      (seller && seller.marketplaceId !== marketplace?.marketplaceId) ||
      (marketplace && coupon.freeShipping && (!seller || !marketplace.sellerFreeShipping))
    ) {
      throw genericCouponError();
    }
    const eligible = marketplace
      ? items.filter(({ variantId }) => marketplace.owners.get(variantId) === seller?.sellerId)
      : items;
    if (eligible.length === 0) {
      throw genericCouponError();
    }
    const result = await calculateCouponRule(
      code,
      coupon,
      eligible,
      currency,
      transaction,
      shopperKey,
      discountsByVariant,
      { ...configuredPolicy, order },
    );
    const checkoutCoupon =
      marketplace && seller && result.freeShipping
        ? { ...result, freeShipping: false, sellerFreeShippingId: seller.sellerId }
        : result;
    applied.push({
      position,
      coupon: couponEnabled
        ? { ...checkoutCoupon, couponEnabledPolicyRevision: couponEnabled.revision }
        : checkoutCoupon,
    });
    for (const line of result.lineDiscounts) {
      discountsByVariant.set(
        line.variantId,
        (discountsByVariant.get(line.variantId) ?? 0) + line.amount,
      );
    }
  }
  return applied.sort((left, right) => left.position - right.position).map(({ coupon }) => coupon);
}

export async function applyCouponToCart(
  name: string,
  owner: string,
  rawCode: string,
  options: {
    request?: Request;
    resolveCouponPricing?: CheckoutCouponPricingResolver;
    marketplace?: MarketplaceCheckoutConfig;
    itemPricingExtensions?: Array<CommerceItemPricingExtension>;
  } = {},
) {
  const code = requireCouponCode(rawCode);
  const cart = await updateCartCoupons(name, owner, [code], async (items, currentCodes, cart) => {
    if (currentCodes.some((current) => requireCouponCode(current) === code)) {
      throw genericCouponError();
    }
    const incomingCoupon = await findCoupon(code);
    let nextCodes = [...currentCodes, code];
    if (incomingCoupon.individualUse) {
      nextCodes = [code];
    } else {
      const currentCoupons = await Promise.all(currentCodes.map((current) => findCoupon(current)));
      if (currentCoupons.some((current) => current.individualUse)) {
        throw genericCouponError();
      }
    }
    const cartCurrency = items[0]?.currency;
    if (!cartCurrency) {
      throw genericCouponError();
    }
    const selections = await Promise.all(
      items.map(async ({ variantId, quantity, attributeTermIds, configuration, currency }) => {
        const selection = await loadConfiguredCatalogSelection(
          variantId,
          quantity,
          {
            attributeTermIds,
            requestedCurrency: currency,
          },
          configuration,
          options.itemPricingExtensions,
        );
        return {
          ...selection,
          item: await priceConfiguredItem(
            selection.item,
            configuration,
            options.itemPricingExtensions,
            undefined,
            owner,
          ),
        };
      }),
    );
    let couponLineSubtotals = new Map(
      selections.map(({ item }) => [item.variantId, itemLineSubtotal(item)]),
    );
    if (options.resolveCouponPricing) {
      if (!options.request) {
        throw new CmsError(
          "A shopper request is required to validate coupon pricing.",
          "UNAUTHORIZED",
        );
      }
      const adjustmentItems = selections.map(
        ({ item, taxProfile, shippingClassId, requiresShipping, weight }) => ({
          ...item,
          lineSubtotal: itemLineSubtotal(item),
          ...taxProfile,
          ...(requiresShipping && shippingClassId ? { shippingClassId } : null),
          ...(requiresShipping && weight !== undefined ? { weight } : null),
        }),
      );
      const subtotal = adjustmentItems.reduce(
        (total, item) => total + BigInt(item.lineSubtotal),
        0n,
      );
      if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw genericCouponError();
      }
      const pricing = await options.resolveCouponPricing({
        request: options.request,
        items: adjustmentItems,
        currency: cartCurrency,
        subtotal: Number(subtotal),
        shippingTaxClass: { mode: "inherit", classOrder: [] },
        ...(cart.shippingMethodId ? { shippingMethodId: cart.shippingMethodId } : null),
        ...(cart.checkoutDestination ? { checkoutDestination: cart.checkoutDestination } : null),
        ...(cart.billingDestination ? { billingDestination: cart.billingDestination } : null),
      });
      const parsedPricing = z
        .strictObject({
          lineSubtotals: z.array(
            z.strictObject({
              variantId: z.string().min(1),
              lineSubtotal: z.number().int().nonnegative().safe(),
            }),
          ),
          version: z.string().min(1).max(512),
        })
        .safeParse(pricing);
      const pricedLines = new Map(
        parsedPricing.success
          ? parsedPricing.data.lineSubtotals.map((line) => [line.variantId, line.lineSubtotal])
          : [],
      );
      if (
        !parsedPricing.success ||
        pricedLines.size !== parsedPricing.data.lineSubtotals.length ||
        pricedLines.size !== adjustmentItems.length ||
        adjustmentItems.some((item) => {
          const amount = pricedLines.get(item.variantId);
          return amount === undefined || amount > item.lineSubtotal;
        })
      ) {
        throw new CmsError("Checkout coupon pricing is unavailable.", "CONFLICT", {
          reason: "COUPON_PRICING_UNAVAILABLE",
        });
      }
      couponLineSubtotals = pricedLines;
    }
    await calculateCoupons(
      nextCodes,
      selections.map(({ item, productCategoryIds, productBrandIds, onSale }) => ({
        ...item,
        lineSubtotal: couponLineSubtotals.get(item.variantId) ?? itemLineSubtotal(item),
        productCategoryIds,
        productBrandIds,
        onSale,
      })),
      cartCurrency,
      undefined,
      cartId(name, owner),
      options.marketplace
        ? await loadMarketplaceCouponOwners(
            options.marketplace,
            options.request,
            selections.map(({ item }) => item),
          )
        : undefined,
    );
    return nextCodes;
  });
  return cart;
}

export async function removeCouponFromCart(name: string, owner: string, rawCode?: string) {
  const code = rawCode === undefined ? undefined : requireCouponCode(rawCode);
  return updateCartCoupons(name, owner, [], (_items, currentCodes) =>
    code ? currentCodes.filter((current) => requireCouponCode(current) !== code) : [],
  );
}

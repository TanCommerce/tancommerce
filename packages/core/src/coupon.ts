import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutAttemptCollection, couponCollection } from "./collections/index.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";
import { cartId, loadCatalogSelection, updateCartCoupon } from "./cart-store.ts";
import type { CartItem, CheckoutCoupon } from "./types.ts";

type CouponItem = CartItem & { productCategoryIds: ReadonlyArray<string> };

const couponRuleSchema = z
  .object({
    code: z.string().min(1).max(64),
    status: z.enum(["active", "disabled", "expired"]).default("active"),
    discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
    amount: z.number().int().nonnegative().safe(),
    freeShipping: z.boolean().default(false),
    currency: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
    expiresAt: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
    includedProductIds: z.array(z.string().min(1)).default([]),
    excludedProductIds: z.array(z.string().min(1)).default([]),
    includedCategoryIds: z.array(z.string().min(1)).default([]),
    excludedCategoryIds: z.array(z.string().min(1)).default([]),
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

function cartMerchandiseSubtotal(items: ReadonlyArray<CartItem>) {
  const subtotal = items.reduce(
    (total, item) => total + BigInt(item.unitAmount) * BigInt(item.quantity),
    0n,
  );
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
    where: [{ field: "couponCode", value: coupon.code, scalar: true }],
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
  items: ReadonlyArray<CartItem>,
  requestedAmount: number,
): Array<{ variantId: string; amount: number }> {
  const lineSubtotals = items.map(({ unitAmount, quantity }) => {
    const amount = BigInt(unitAmount) * BigInt(quantity);
    if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw genericCouponError();
    }
    return amount;
  });
  const discounts = items.map(() => 0n);
  let remaining = BigInt(requestedAmount);

  while (remaining > 0n) {
    const eligibleIndexes = lineSubtotals.flatMap((subtotal, index) =>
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
        const subtotal = lineSubtotals[index];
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
      const subtotal = lineSubtotals[index];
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
    (parsed.data.expiresAt !== undefined &&
      (!Number.isFinite(Date.parse(parsed.data.expiresAt)) ||
        Date.parse(parsed.data.expiresAt) <= Date.now()))
  ) {
    throw genericCouponError();
  }
  return { ...parsed.data, ruleRevision };
}

export async function calculateCoupon(
  rawCode: string,
  items: ReadonlyArray<CouponItem>,
  currency: string,
  transaction?: StorageOps,
  shopperKey?: string,
): Promise<CheckoutCoupon> {
  const code = requireCouponCode(rawCode);
  const coupon = await findCoupon(code, transaction);
  await assertCouponUsageAvailable(coupon, transaction, shopperKey);
  const subtotal = cartMerchandiseSubtotal(items);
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
  const matchesCategory = (item: CouponItem, ids: ReadonlyArray<string>) =>
    item.productCategoryIds.some((id) => ids.includes(id));
  if (
    (coupon.includedProductIds.length > 0 &&
      !items.some((item) => matchesProduct(item, coupon.includedProductIds))) ||
    (coupon.includedCategoryIds.length > 0 &&
      !items.some((item) => matchesCategory(item, coupon.includedCategoryIds)))
  ) {
    throw genericCouponError();
  }

  const restrictedCartCoupon = coupon.discountType === "fixed_cart";
  if (
    restrictedCartCoupon &&
    items.some(
      (item) =>
        matchesProduct(item, coupon.excludedProductIds) ||
        matchesCategory(item, coupon.excludedCategoryIds),
    )
  ) {
    throw genericCouponError();
  }

  const hasIncludedProducts = coupon.includedProductIds.length > 0;
  const hasIncludedCategories = coupon.includedCategoryIds.length > 0;
  const eligibleItems = restrictedCartCoupon
    ? items
    : items.filter((item) => {
        const hasAnyInclusion = hasIncludedProducts || hasIncludedCategories;
        const included =
          !hasAnyInclusion ||
          (hasIncludedProducts && matchesProduct(item, coupon.includedProductIds)) ||
          (hasIncludedCategories && matchesCategory(item, coupon.includedCategoryIds));
        const excluded =
          matchesProduct(item, coupon.excludedProductIds) ||
          matchesCategory(item, coupon.excludedCategoryIds);
        return included && !excluded;
      });
  if (!restrictedCartCoupon && eligibleItems.length === 0) {
    throw genericCouponError();
  }
  const eligibleVariantIds = new Set(eligibleItems.map(({ variantId }) => variantId));
  let remainingItemLimit = coupon.limitUsageToItems;

  const lineDiscounts = items.map((item) => {
    if (!eligibleVariantIds.has(item.variantId)) {
      return { variantId: item.variantId, amount: 0 };
    }
    const appliesItemLimit = coupon.discountType !== "fixed_cart" && remainingItemLimit > 0;
    const discountedQuantity = appliesItemLimit
      ? Math.min(item.quantity, remainingItemLimit)
      : item.quantity;
    if (appliesItemLimit) {
      remainingItemLimit -= discountedQuantity;
    }
    const lineSubtotal = BigInt(item.unitAmount) * BigInt(discountedQuantity);
    if (lineSubtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw genericCouponError();
    }
    let amount = 0n;
    if (coupon.discountType === "percent") {
      amount = (lineSubtotal * BigInt(coupon.amount)) / 10_000n;
    } else if (coupon.discountType === "fixed_product") {
      const requested = BigInt(coupon.amount) * BigInt(discountedQuantity);
      amount = requested < lineSubtotal ? requested : lineSubtotal;
    }
    return { variantId: item.variantId, amount: Number(amount) };
  });

  const allocated =
    coupon.discountType === "fixed_cart"
      ? fixedCartLineDiscounts(eligibleItems, coupon.amount)
      : lineDiscounts;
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
    code,
    discountType: coupon.discountType,
    discount,
    lineDiscounts: reconciled,
    ruleRevision: coupon.ruleRevision,
    freeShipping: coupon.freeShipping,
  };
}

export async function applyCouponToCart(name: string, owner: string, rawCode: string) {
  const code = requireCouponCode(rawCode);
  const cart = await updateCartCoupon(name, owner, code, async (items) => {
    const cartCurrency = items[0]?.currency;
    if (!cartCurrency) {
      throw genericCouponError();
    }
    const selections = await Promise.all(
      items.map(({ variantId, quantity }) => loadCatalogSelection(variantId, quantity)),
    );
    await calculateCoupon(
      code,
      selections.map(({ item, productCategoryIds }) => ({ ...item, productCategoryIds })),
      cartCurrency,
      undefined,
      cartId(name, owner),
    );
  });
  return cart;
}

export async function removeCouponFromCart(name: string, owner: string) {
  return updateCartCoupon(name, owner, null);
}

import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { couponCollection } from "./collections/index.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";
import { updateCartCoupon } from "./cart-store.ts";
import type { CartItem, CheckoutCoupon } from "./types.ts";

const couponRuleSchema = z.object({
  code: z.string().min(1).max(64),
  status: z.enum(["active", "disabled", "expired"]).default("active"),
  discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
  amount: z.number().int().positive().safe(),
  currency: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  expiresAt: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
});

const genericCouponError = () =>
  new CmsError("This coupon could not be applied to your cart.", "CONFLICT", {
    reason: "COUPON_UNAVAILABLE",
  });

function requireCouponCode(value: string) {
  const code = normalizeCouponCode(value);
  if (!isValidCouponCode(code)) {
    throw genericCouponError();
  }
  return code;
}

function proportionalLineDiscounts(
  items: ReadonlyArray<CartItem>,
  requestedAmount: number,
): Array<{ variantId: string; amount: number }> {
  const lineSubtotals = items.map((item) => item.unitAmount * item.quantity);
  const subtotal = lineSubtotals.reduce((total, amount) => total + BigInt(amount), 0n);
  if (subtotal <= 0n) {
    return items.map(({ variantId }) => ({ variantId, amount: 0 }));
  }
  const amount = BigInt(requestedAmount) < subtotal ? BigInt(requestedAmount) : subtotal;
  const discounts = lineSubtotals.map((lineSubtotal) =>
    Number((amount * BigInt(lineSubtotal)) / subtotal),
  );
  let remainder = Number(
    amount - discounts.reduce((total, discount) => total + BigInt(discount), 0n),
  );
  for (let index = 0; remainder > 0 && index < discounts.length; index++) {
    const lineSubtotal = lineSubtotals[index] ?? 0;
    const current = discounts[index] ?? 0;
    if (current < lineSubtotal) {
      discounts[index] = current + 1;
      remainder--;
      if (index === discounts.length - 1 && remainder > 0) {
        index = -1;
      }
    }
  }
  return items.map(({ variantId }, index) => ({
    variantId,
    amount: discounts[index] ?? 0,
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
  if (
    !parsed.success ||
    parsed.data.code !== code ||
    parsed.data.status !== "active" ||
    (parsed.data.discountType === "percent" && parsed.data.amount > 10_000) ||
    (parsed.data.expiresAt !== undefined &&
      (!Number.isFinite(Date.parse(parsed.data.expiresAt)) ||
        Date.parse(parsed.data.expiresAt) <= Date.now()))
  ) {
    throw genericCouponError();
  }
  return parsed.data;
}

export async function calculateCoupon(
  rawCode: string,
  items: ReadonlyArray<CartItem>,
  currency: string,
  transaction?: StorageOps,
): Promise<CheckoutCoupon> {
  const code = requireCouponCode(rawCode);
  const coupon = await findCoupon(code, transaction);
  if (coupon.discountType !== "percent" && (coupon.currency !== currency || coupon.amount <= 0)) {
    throw genericCouponError();
  }

  const lineDiscounts = items.map((item) => {
    const lineSubtotal = BigInt(item.unitAmount) * BigInt(item.quantity);
    if (lineSubtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw genericCouponError();
    }
    let amount = 0n;
    if (coupon.discountType === "percent") {
      amount = (lineSubtotal * BigInt(coupon.amount)) / 10_000n;
    } else if (coupon.discountType === "fixed_product") {
      const requested = BigInt(coupon.amount) * BigInt(item.quantity);
      amount = requested < lineSubtotal ? requested : lineSubtotal;
    }
    return { variantId: item.variantId, amount: Number(amount) };
  });

  const allocated =
    coupon.discountType === "fixed_cart"
      ? proportionalLineDiscounts(items, coupon.amount)
      : lineDiscounts;
  const discount = allocated.reduce((total, line) => total + line.amount, 0);
  if (!Number.isSafeInteger(discount)) {
    throw genericCouponError();
  }
  return {
    code,
    discountType: coupon.discountType,
    discount,
    lineDiscounts: allocated,
  };
}

export async function applyCouponToCart(name: string, owner: string, rawCode: string) {
  const code = requireCouponCode(rawCode);
  const cart = await updateCartCoupon(name, owner, code, async (items) => {
    const cartCurrency = items[0]?.currency;
    if (!cartCurrency) {
      throw genericCouponError();
    }
    await calculateCoupon(code, items, cartCurrency);
  });
  return cart;
}

export async function removeCouponFromCart(name: string, owner: string) {
  return updateCartCoupon(name, owner, null);
}

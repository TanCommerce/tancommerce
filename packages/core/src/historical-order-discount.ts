import { CmsError } from "@tanstack/cms-core";

type HistoricalDiscount = {
  code: string;
  discountType: "percent" | "fixed_product" | "fixed_cart";
  ruleRevision: number;
  lineDiscounts: Array<{ variantId: string; amount: number }>;
};

/** Validate exact historical coupon allocations before preserving them in a snapshot. */
export function buildHistoricalDiscount(
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>,
  discount?: HistoricalDiscount,
) {
  const discounts = new Map(
    discount?.lineDiscounts.map((line) => [line.variantId, line.amount]) ?? [],
  );
  let discountAmount = 0n;
  if (discount) {
    if (discounts.size !== items.length || discount.lineDiscounts.length !== items.length) {
      throw new CmsError("Historical discount lines do not match order items.", "CONFLICT");
    }
    for (const item of items) {
      const amount = discounts.get(item.variantId);
      if (
        amount === undefined ||
        BigInt(amount) > BigInt(item.quantity) * BigInt(item.unitAmount)
      ) {
        throw new CmsError("Historical discount allocation is invalid.", "CONFLICT");
      }
      discountAmount += BigInt(amount);
    }
    if (!discountAmount) {
      throw new CmsError("Historical discount must be positive.", "CONFLICT");
    }
  }
  return { discounts, discountAmount };
}

import type { CheckoutAdjustments, CheckoutCoupon, CheckoutQuote } from "./types.ts";

/** Hide stock-only components from shopper-facing projections. */
export function shopperQuote<
  T extends {
    items: ReadonlyArray<{ variantId: string; shopperHidden?: true }>;
    adjustments?: CheckoutAdjustments;
    coupon?: CheckoutCoupon;
    coupons?: Array<CheckoutCoupon>;
    priceChanges?: CheckoutQuote["priceChanges"];
  },
>(quote: T): T {
  const hidden = new Set(
    quote.items.filter((item) => item.shopperHidden).map((item) => item.variantId),
  );
  if (!hidden.size) {
    return quote;
  }
  const couponView = (coupon: CheckoutCoupon) => ({
    ...coupon,
    lineDiscounts: coupon.lineDiscounts.filter((line) => !hidden.has(line.variantId)),
  });
  const adjustments = quote.adjustments;
  return {
    ...quote,
    items: quote.items.filter((item) => !item.shopperHidden),
    ...(quote.priceChanges
      ? { priceChanges: quote.priceChanges.filter((line) => !hidden.has(line.variantId)) }
      : null),
    ...(quote.coupon ? { coupon: couponView(quote.coupon) } : null),
    ...(quote.coupons ? { coupons: quote.coupons.map(couponView) } : null),
    ...(adjustments?.taxBreakdown
      ? {
          adjustments: {
            ...adjustments,
            taxBreakdown: {
              ...adjustments.taxBreakdown,
              lines: adjustments.taxBreakdown.lines.filter((line) => !hidden.has(line.variantId)),
            },
          },
        }
      : null),
  };
}

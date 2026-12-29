import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { cmsCheckoutRequest } from "./checkout-host.ts";
import { loadCheckoutTaxPresentation } from "./checkout-tax-display.server.ts";

const amount = z.number().int().nonnegative().safe();
const fee = z.object({
  id: z.string(),
  name: z.string(),
  amount,
  taxable: z.boolean(),
  taxClass: z.string().nullable(),
  taxes: z.array(z.object({ rateId: z.union([z.string(), z.number()]), amount })),
  taxAmount: amount,
  grossAmount: amount,
});
const breakdown = z.object({
  priceBasis: z.enum(["inclusive", "exclusive"]).optional(),
  lines: z.array(
    z.object({
      variantId: z.string(),
      taxClass: z.string().optional(),
      baseTaxAmount: amount.optional(),
      amount,
      netAmount: amount,
      grossAmount: amount,
      taxAmount: amount,
      taxes: z.array(z.object({ rateId: z.union([z.string(), z.number()]), amount })),
    }),
  ),
  shipping: z.object({
    amount,
    netAmount: amount,
    grossAmount: amount,
    taxAmount: amount,
    taxes: z.array(z.object({ rateId: z.union([z.string(), z.number()]), amount })),
  }),
  taxAmount: amount,
});
const coupon = z.object({
  lineDiscounts: z.array(z.object({ variantId: z.string(), amount })),
});
const quote = z.object({
  currency: z.string(),
  adjustments: z.object({
    shipping: amount,
    discount: amount,
    tax: amount,
    fees: z.array(fee).optional(),
    taxBreakdown: breakdown.optional(),
  }),
  items: z.array(
    z.object({
      variantId: z.string(),
      unitAmount: amount,
      lineAdjustment: z.int().safe().optional(),
      quantity: z.number().int().positive().safe(),
    }),
  ),
  coupon: coupon.optional(),
  coupons: z.array(coupon).optional(),
});
const destination = z.object({
  country: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/)
    .transform((country) => country.toUpperCase()),
  region: z.string().trim().max(128).optional(),
  postcode: z.string().trim().max(32).optional(),
  city: z.string().trim().max(128).optional(),
});

/** Resolve mini-cart tax prices from the server-owned quote and saved cart only. */
export const loadCartTaxPresentation = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutQuote", {});
    if (!response.ok) {
      return { available: false as const, message: "Tax-adjusted cart prices are unavailable." };
    }
    const body: unknown = await response.json();
    const result = z.object({ result: quote }).safeParse(body).data?.result;
    if (!result) {
      return { available: false as const, message: "Tax-adjusted cart prices are unavailable." };
    }
    const cartResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetCart", {});
    const cartBody: unknown = cartResponse.ok ? await cartResponse.json() : null;
    const cart = z
      .object({
        result: z.object({
          items: z.array(z.object({ variantId: z.string(), productId: z.string() })).optional(),
          checkoutDestination: destination.optional(),
          billingDestination: destination.optional(),
        }),
      })
      .safeParse(cartBody).data?.result;
    const productIdByVariant = new Map(
      cart?.items?.map((item) => [item.variantId, item.productId]) ?? [],
    );

    const discounts = new Map<string, bigint>();
    for (const appliedCoupon of result.coupons ?? (result.coupon ? [result.coupon] : [])) {
      for (const line of appliedCoupon.lineDiscounts) {
        discounts.set(line.variantId, (discounts.get(line.variantId) ?? 0n) + BigInt(line.amount));
      }
    }
    for (const discount of discounts.values()) {
      if (discount > BigInt(Number.MAX_SAFE_INTEGER)) {
        return { available: false as const, message: "Tax-adjusted cart prices are unavailable." };
      }
    }

    const presentation = await loadCheckoutTaxPresentation({
      total: result.adjustments.tax,
      totalDiscount: result.adjustments.discount,
      items: result.items.map((item) => ({
        variantId: item.variantId,
        productId: productIdByVariant.get(item.variantId),
        unitAmount: item.unitAmount,
        lineAdjustment: item.lineAdjustment,
        quantity: item.quantity,
        discount: Number(discounts.get(item.variantId) ?? 0n),
      })),
      shippingAmount: result.adjustments.shipping,
      ...(result.adjustments.fees ? { fees: result.adjustments.fees } : null),
      ...(cart?.checkoutDestination ? { shippingDestination: cart.checkoutDestination } : null),
      ...(cart?.billingDestination ? { billingDestination: cart.billingDestination } : null),
      ...(result.adjustments.taxBreakdown ? { breakdown: result.adjustments.taxBreakdown } : null),
    });
    if (presentation.taxDisplayUnavailable) {
      return { available: false as const, message: presentation.taxDisplayMessage };
    }
    const subtotal = result.items.reduce(
      (total, item) => total + BigInt(presentation.displayLineAmounts[item.variantId] ?? 0),
      0n,
    );
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { available: false as const, message: "Tax-adjusted cart prices are unavailable." };
    }

    return {
      available: true as const,
      currency: result.currency,
      subtotal: Number(subtotal),
      priceDisplaySuffix: presentation.priceDisplaySuffix,
      taxDisplayCart: presentation.taxDisplayCart,
      taxPriceBasis: presentation.taxPriceBasis,
      lines: result.items.map((item) => ({
        variantId: item.variantId,
        unitAmount: item.unitAmount,
        lineAdjustment: item.lineAdjustment,
        quantity: item.quantity,
        amount: presentation.displayLineAmounts[item.variantId] ?? null,
        originalAmount: presentation.displayOriginalLineAmounts[item.variantId] ?? null,
      })),
    };
  } catch {
    return { available: false as const, message: "Tax-adjusted cart prices are unavailable." };
  }
});

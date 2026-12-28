import { z } from "zod";
import type { CheckoutQuote } from "./types.ts";

const amount = z.int().nonnegative().safe();
const identifier = z.string().min(1).max(256);
const inputSchema = z.strictObject({
  id: identifier,
  quote: z.object({
    currency: z.string().regex(/^[A-Z]{3}$/),
    items: z
      .array(
        z.object({
          variantId: identifier,
          quantity: z.int().positive().safe(),
          unitAmount: amount,
          lineSubtotal: amount,
          currency: z.string(),
        }),
      )
      .min(1)
      .max(100),
    subtotal: amount,
    payableAmount: amount,
    adjustments: z.object({
      shipping: amount,
      discount: amount,
      tax: amount,
      taxBreakdown: z
        .object({ priceBasis: z.enum(["exclusive", "inclusive"]).optional() })
        .optional(),
      fees: z.array(z.object({ amount })).max(100).optional(),
    }),
  }),
  titles: z.record(identifier, z.string().trim().min(1).max(500)),
});

/**
 * Project a server-authorized, freshly priced quote into a UCP cart response.
 * The host supplies an opaque, owner-bound cart ID and authorized variant titles.
 * No cart is created or exposed by this function.
 */
export function projectUcpCart(input: {
  id: string;
  quote: CheckoutQuote;
  titles: Readonly<Record<string, string>>;
}) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "unsupported_quote" } as const;
  }
  const { id, quote, titles } = parsed.data;
  const { items, currency, subtotal, payableAmount, adjustments } = quote;
  if (adjustments.taxBreakdown?.priceBasis === "inclusive") {
    return { status: "unsupported_quote" } as const;
  }
  const seen = new Set<string>();
  let sum = 0n;
  const lineItems = [];
  for (const item of items) {
    const title = Object.hasOwn(titles, item.variantId) ? titles[item.variantId] : undefined;
    const line = BigInt(item.unitAmount) * BigInt(item.quantity);
    if (
      !title ||
      seen.has(item.variantId) ||
      item.currency !== currency ||
      line !== BigInt(item.lineSubtotal)
    ) {
      return { status: "unsupported_quote" } as const;
    }
    seen.add(item.variantId);
    sum += line;
    lineItems.push({
      id: item.variantId,
      item: { id: item.variantId, title, price: item.unitAmount },
      quantity: item.quantity,
      totals: [
        { type: "subtotal", amount: item.lineSubtotal },
        { type: "total", amount: item.lineSubtotal },
      ],
    });
  }
  const fees = (adjustments.fees ?? []).reduce((total, fee) => total + BigInt(fee.amount), 0n);
  const total =
    sum +
    BigInt(adjustments.shipping) -
    BigInt(adjustments.discount) +
    BigInt(adjustments.tax) +
    fees;
  if (
    sum !== BigInt(subtotal) ||
    total !== BigInt(payableAmount) ||
    fees > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return { status: "unsupported_quote" } as const;
  }
  const totals = [
    { type: "subtotal", amount: subtotal },
    ...(adjustments.discount ? [{ type: "discount", amount: -adjustments.discount }] : []),
    ...(adjustments.shipping ? [{ type: "fulfillment", amount: adjustments.shipping }] : []),
    ...(adjustments.tax ? [{ type: "tax", amount: adjustments.tax }] : []),
    ...(fees ? [{ type: "fee", amount: Number(fees) }] : []),
    { type: "total", amount: payableAmount },
  ];
  return {
    status: "projected",
    cart: {
      ucp: { version: "2026-04-08", status: "success" },
      id,
      currency,
      line_items: lineItems,
      totals,
    },
  } as const;
}

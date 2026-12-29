import { z } from "zod";

/** A server-calculated line adjustment captured for display only. */
export const addOnPriceDisplaySchema = z.object({
  amount: z.int().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  cart: z.boolean(),
  order: z.boolean(),
});

/** Format minor units without losing precision for large safe integers. */
export function formatAddOnDisplayPrice(price: z.infer<typeof addOnPriceDisplaySchema>) {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency: price.currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  const amount = BigInt(price.amount);
  const magnitude = amount < 0n ? -amount : amount;
  const scale = 10n ** BigInt(digits);
  const whole = magnitude / scale;
  const fraction = (magnitude % scale).toString().padStart(digits, "0");
  // Negative zero retains the sign for discounts smaller than one currency unit.
  const signed = amount < 0n ? (whole === 0n ? -0 : -whole) : whole;
  return formatter
    .formatToParts(signed)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
}

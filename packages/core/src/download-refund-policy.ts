import { z } from "zod";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";

const orderItems = z
  .array(z.object({ variantId: z.string().min(1).max(256), quantity: z.int().positive().safe() }))
  .max(500);
const refundOrder = z.object({
  status: z.enum(["paid", "processing", "fulfilled", "partially_refunded"]),
  paymentStatus: z.literal("partially_refunded"),
  amount: z.int().positive().safe(),
  refundedAmount: z.int().positive().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  items: orderItems,
  refundLedger: orderRefundLedgerSchema,
});

/**
 * Return fully refunded variants from confirmed, fully attributed refunds.
 * Ambiguous, pending and inconsistent ledgers cannot authorize downloads.
 */
export function refundedDownloadVariants(value: unknown, orderId: string): Set<string> | null {
  const parsed = refundOrder.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const order = parsed.data;
  if (order.refundLedger.orderId !== orderId || order.refundedAmount >= order.amount) {
    return null;
  }
  const purchased = new Map(order.items.map((item) => [item.variantId, item.quantity]));
  if (purchased.size !== order.items.length) {
    return null;
  }
  const refunded = new Map<string, number>();
  const requestIds = new Set<string>();
  let total = 0n;
  for (const entry of order.refundLedger.entries) {
    if (requestIds.has(entry.requestId) || entry.currency !== order.currency) {
      return null;
    }
    requestIds.add(entry.requestId);
    if (entry.status === "provider_failed") {
      continue;
    }
    if (
      entry.status !== "recorded" ||
      !entry.components ||
      (entry.method !== "manual" &&
        !(entry.method === "stripe" && entry.providerStatus === "succeeded"))
    ) {
      return null;
    }
    const { items, shipping, fees } = entry.components;
    const allocated = [
      ...items.map((item) => item.amount),
      ...(shipping ? [shipping.amount] : []),
      ...fees.map((fee) => fee.amount),
    ].reduce((sum, amount) => sum + BigInt(amount), 0n);
    if (allocated !== BigInt(entry.amount)) {
      return null;
    }
    total += BigInt(entry.amount);
    for (const item of items) {
      const quantity = (refunded.get(item.variantId) ?? 0) + item.quantity;
      if (!Number.isSafeInteger(quantity) || quantity > (purchased.get(item.variantId) ?? 0)) {
        return null;
      }
      refunded.set(item.variantId, quantity);
    }
  }
  if (total !== BigInt(order.refundedAmount)) {
    return null;
  }
  const fullyRefunded = new Set<string>();
  for (const [id, quantity] of refunded) {
    if (quantity === purchased.get(id)) {
      fullyRefunded.add(id);
    }
  }
  return fullyRefunded;
}

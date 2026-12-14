/** A captured payment remains a valid order after a partial or full refund. */
export function hasCapturedOrderPayment(value: unknown): boolean {
  return value === "paid" || value === "partially_refunded" || value === "refunded";
}

/** Fully refunded orders cannot create new seller payouts. */
export function canFulfillPaidOrder(value: unknown): boolean {
  return value === "paid" || value === "partially_refunded";
}

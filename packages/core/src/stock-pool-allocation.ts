type Backorders = "no" | "notify" | "allow";

type StockRequest = {
  variantId: string;
  stockKey: string;
  quantity: number;
  available: number | null;
  backorders: Backorders;
};

/** Allocate in request order, sharing the remaining quantity for each stock owner. */
export function allocateStockPools(requests: ReadonlyArray<StockRequest>) {
  const pools = new Map<
    string,
    { initial: number | null; remaining: number | null; policy: Backorders }
  >();
  const variants = new Set<string>();
  const allocations = [];
  for (const request of requests) {
    if (
      variants.has(request.variantId) ||
      !request.stockKey ||
      !Number.isSafeInteger(request.quantity) ||
      request.quantity <= 0 ||
      (request.available !== null &&
        (!Number.isSafeInteger(request.available) || request.available < 0))
    ) {
      return null;
    }
    variants.add(request.variantId);
    const pool = pools.get(request.stockKey) ?? {
      initial: request.available,
      remaining: request.available,
      policy: request.backorders,
    };
    if (pool.initial !== request.available || pool.policy !== request.backorders) {
      return null;
    }
    if (pool.remaining !== null && pool.remaining < request.quantity && pool.policy === "no") {
      return null;
    }
    const reservedQuantity =
      pool.remaining === null ? request.quantity : Math.min(pool.remaining, request.quantity);
    if (pool.remaining !== null) {
      pool.remaining -= reservedQuantity;
    }
    pools.set(request.stockKey, pool);
    allocations.push({
      variantId: request.variantId,
      reservedQuantity,
      backorderedQuantity: request.quantity - reservedQuantity,
      backorders: request.backorders,
    });
  }
  return allocations;
}

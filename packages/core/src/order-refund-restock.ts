import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { OrderRefundComponents } from "./order-refund-components.ts";
import type { readStockReservations } from "./checkout-store.ts";
import { restoreStockPools } from "./stock-pool-restock.ts";

const itemSchema = z
  .object({
    variantId: z.string().min(1).max(256),
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().nonnegative().safe().optional(),
  })
  .refine((item) => (item.backorderedQuantity ?? 0) <= item.quantity);

/** Restore only inventory that this checkout attempt previously reduced. */
export async function restockOrderRefundItems(input: {
  transaction: StorageOps;
  orderItems: unknown;
  completedEffects: unknown;
  stockReservations: ReturnType<typeof readStockReservations>;
  components: OrderRefundComponents;
  previousRestocks: ReadonlyArray<OrderRefundComponents>;
  actor: string;
}) {
  const orderItems = z.array(itemSchema).max(500).safeParse(input.orderItems);
  const completedEffects = z.array(z.string()).safeParse(input.completedEffects);
  if (!orderItems.success || !completedEffects.success) {
    throw new CmsError("Original order inventory details are unavailable.", "CONFLICT");
  }
  const orderItemsByVariant = new Map(orderItems.data.map((item) => [item.variantId, item]));
  if (orderItemsByVariant.size !== orderItems.data.length) {
    throw new CmsError("Original order inventory details are inconsistent.", "CONFLICT");
  }
  const reducedVariants = new Set(
    completedEffects.data
      .filter((effect) => effect.startsWith("inventory:"))
      .map((effect) => effect.slice("inventory:".length)),
  );
  const quantities = new Map<string, number>();
  const previouslyRestocked = new Map<string, number>();
  for (const components of input.previousRestocks) {
    for (const item of components.items) {
      previouslyRestocked.set(
        item.variantId,
        (previouslyRestocked.get(item.variantId) ?? 0) + item.quantity,
      );
    }
  }
  for (const item of input.components.items) {
    const orderItem = orderItemsByVariant.get(item.variantId);
    const previous = previouslyRestocked.get(item.variantId) ?? 0;
    if (!orderItem || previous + item.quantity > orderItem.quantity) {
      throw new CmsError("Refund item quantity exceeds the original order.", "CONFLICT");
    }
    if (reducedVariants.has(item.variantId)) {
      const allocated = orderItem.quantity - (orderItem.backorderedQuantity ?? 0);
      const restock = Math.min(allocated, previous + item.quantity) - Math.min(allocated, previous);
      if (restock > 0) {
        quantities.set(item.variantId, restock);
      }
    }
  }

  await restoreStockPools(input.transaction, quantities, input.stockReservations, input.actor);
}

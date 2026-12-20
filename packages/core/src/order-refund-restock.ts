import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { productVariantCollection } from "./collections/index.ts";
import type { OrderRefundComponents } from "./order-refund-components.ts";

const context = systemContext("restore tracked inventory for an order refund");
const itemSchema = z.object({
  variantId: z.string().min(1).max(256),
  quantity: z.int().positive().safe(),
});

/** Restore only inventory that this checkout attempt previously reduced. */
export async function restockOrderRefundItems(input: {
  transaction: StorageOps;
  orderItems: unknown;
  completedEffects: unknown;
  components: OrderRefundComponents;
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
  for (const item of input.components.items) {
    const orderItem = orderItemsByVariant.get(item.variantId);
    if (!orderItem || item.quantity > orderItem.quantity) {
      throw new CmsError("Refund item quantity exceeds the original order.", "CONFLICT");
    }
    if (reducedVariants.has(item.variantId)) {
      quantities.set(item.variantId, item.quantity);
    }
  }

  const ids = [...quantities.keys()].sort();
  if (ids.length === 0) {
    return;
  }
  const rows = await input.transaction.getDocuments(productVariantCollection.name, ids);
  if (rows.length !== ids.length) {
    throw new CmsError("Tracked refund inventory is unavailable.", "CONFLICT");
  }
  for (const row of rows) {
    const inventory = z.int().nonnegative().safe().safeParse(row.doc.inventory);
    const quantity = quantities.get(row.id);
    if (
      row.deletedAt ||
      (row.doc.trackInventory !== undefined && row.doc.trackInventory !== true) ||
      !inventory.success ||
      !quantity ||
      !Number.isSafeInteger(inventory.data + quantity)
    ) {
      throw new CmsError("Tracked refund inventory is unavailable.", "CONFLICT");
    }
    await commitDocument(
      productVariantCollection.name,
      row.id,
      { ...row.doc, inventory: inventory.data + quantity },
      {
        ctx: context,
        actor: input.actor,
        expectedRevision: z.int().positive().safe().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
  }
}

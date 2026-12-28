import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import type { readStockReservations } from "./checkout-store.ts";

const context = systemContext("restore tracked inventory for an order");
const unavailable = () => new CmsError("Tracked inventory is unavailable.", "CONFLICT");

/** Restore the stock owner recorded at checkout, once per owner. */
export async function restoreStockPools(
  tx: StorageOps,
  quantities: ReadonlyMap<string, number>,
  reservations: ReturnType<typeof readStockReservations>,
  actor: string,
) {
  const snapshots = new Map(reservations.map((item) => [item.variantId, item]));
  const ids = [...quantities.keys()];
  const variants = await tx.getDocuments(productVariantCollection.name, ids);
  if (variants.length !== ids.length || snapshots.size !== reservations.length) {
    throw unavailable();
  }
  const productIds = [
    ...new Set(
      ids.flatMap((id) => {
        const productId = snapshots.get(id)?.stockProductId;
        return productId ? [productId] : [];
      }),
    ),
  ];
  const products = await tx.getDocuments(productCollection.name, productIds);
  if (products.length !== productIds.length) {
    throw unavailable();
  }
  const changes = new Map<
    string,
    {
      row: (typeof variants)[number];
      collection: string;
      field: "inventory" | "sharedStockQuantity";
      quantity: number;
    }
  >();
  for (const variant of variants) {
    const snapshot = snapshots.get(variant.id);
    const quantity = quantities.get(variant.id);
    const productId = snapshot?.stockProductId;
    const product = productId ? products.find((row) => row.id === productId) : undefined;
    if (
      variant.deletedAt ||
      !snapshot ||
      !quantity ||
      !Number.isSafeInteger(quantity) ||
      quantity > snapshot.reservedQuantity + snapshot.backorderedQuantity ||
      (productId
        ? !product || product.deletedAt || variant.doc.product !== productId
        : variant.doc.stockSource === "product" ||
          (variant.doc.trackInventory !== undefined && variant.doc.trackInventory !== true))
    ) {
      throw unavailable();
    }
    const row = product ?? variant;
    const field = product ? "sharedStockQuantity" : "inventory";
    const collection = product ? productCollection.name : productVariantCollection.name;
    const key = collection + ":" + row.id;
    const previous = changes.get(key);
    changes.set(key, { row, field, collection, quantity: (previous?.quantity ?? 0) + quantity });
  }
  for (const { row, field, collection, quantity } of changes.values()) {
    const stock = z.int().nonnegative().safe().safeParse(row.doc[field]);
    const revision = z.int().positive().safe().safeParse(row.doc._revision);
    if (!stock.success || !revision.success || !Number.isSafeInteger(stock.data + quantity)) {
      throw unavailable();
    }
    await commitDocument(
      collection,
      row.id,
      { ...row.doc, [field]: stock.data + quantity },
      {
        ctx: context,
        actor,
        expectedRevision: revision.data,
        expectedPendingVersion: 0,
      },
    );
  }
}

import { CmsError } from "@tanstack/cms-core";
import { getAs, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { productCollection } from "./collections/index.ts";

/** Re-read POS eligibility while pricing, including inside a future confirmation transaction. */
export async function assertPosProducts(
  productIds: ReadonlyArray<string>,
  transaction?: StorageOps,
) {
  const context = systemContext("Validate POS product eligibility", { mode: "live" });
  for (const id of new Set(productIds)) {
    const record = transaction
      ? await transaction.getDocument(productCollection.name, id)
      : await getAs(context, { collection: productCollection.name, id, populate: false });
    if (
      !record ||
      ("deletedAt" in record && record.deletedAt) ||
      record.doc.published !== true ||
      (record.doc.posVisible !== undefined && record.doc.posVisible !== true) ||
      (record.doc.productType !== undefined &&
        record.doc.productType !== "simple" &&
        record.doc.productType !== "variable")
    ) {
      throw new CmsError("This product is unavailable for POS.", "CONFLICT", {
        reason: "POS_PRODUCT_UNAVAILABLE",
      });
    }
  }
}

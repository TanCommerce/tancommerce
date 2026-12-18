import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { storeSettingsCollection } from "./collections/index.ts";

export const STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID = "product-reviews-enabled";
export const STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY = "product_reviews_enabled";

type StoreProductReviewsSetting = {
  doc: { key?: unknown; valueJson?: unknown };
  deletedAt?: unknown;
} | null;

/** Missing settings retain WooCommerce's enabled-by-default behavior. Invalid settings fail closed. */
export function storeProductReviewsEnabledFromRecord(record: StoreProductReviewsSetting) {
  if (!record || record.deletedAt) {
    return true;
  }
  if (record.doc.key !== STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY) {
    return false;
  }
  return record.doc.valueJson === "yes";
}

/** Products created before this field existed retain the default enabled state. */
export function productReviewsEnabledFromDocument(product: { reviewsEnabled?: unknown }) {
  return product.reviewsEnabled === undefined || product.reviewsEnabled === true;
}

/** Read the private store policy. Infrastructure or configuration failures disable review reads. */
export async function loadStoreProductReviewsEnabled(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<boolean> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    return false;
  }

  try {
    const setting = await source.getDocument(
      storeSettingsCollection.name,
      STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    );
    return storeProductReviewsEnabledFromRecord(setting);
  } catch {
    return false;
  }
}

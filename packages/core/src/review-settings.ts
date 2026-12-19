import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  defaultProductReviewSettings,
  parseProductReviewSettingsJson,
} from "./review-settings-schema.ts";
import type { ProductReviewSettings } from "./review-settings-schema.ts";

export const STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID = "product-reviews-enabled";
export const STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY = "product_reviews_enabled";

type StoreProductReviewsSetting = {
  doc: { key?: unknown; valueJson?: unknown };
  deletedAt?: unknown;
} | null;

const failClosedReviewSettings: ProductReviewSettings = {
  enabled: false,
  verifiedOwnersOnly: true,
  showVerifiedOwnerLabel: false,
  ratingsEnabled: false,
  ratingRequired: true,
  reviewRequestsEnabled: false,
  reviewRequestDelayDays: 7,
};

/** Missing settings retain WooCommerce defaults; legacy yes/no rows remain readable. */
export function storeProductReviewSettingsFromRecord(
  record: StoreProductReviewsSetting,
): ProductReviewSettings {
  if (!record || record.deletedAt) {
    return defaultProductReviewSettings;
  }
  if (record.doc.key !== STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY) {
    return failClosedReviewSettings;
  }
  if (record.doc.valueJson === "yes" || record.doc.valueJson === "no") {
    return { ...defaultProductReviewSettings, enabled: record.doc.valueJson === "yes" };
  }
  return parseProductReviewSettingsJson(record.doc.valueJson) ?? failClosedReviewSettings;
}

/** Invalid settings fail closed before any public review content is returned. */
export function storeProductReviewsEnabledFromRecord(record: StoreProductReviewsSetting) {
  return storeProductReviewSettingsFromRecord(record).enabled;
}

/** Products created before this field existed retain the default enabled state. */
export function productReviewsEnabledFromDocument(product: { reviewsEnabled?: unknown }) {
  return product.reviewsEnabled === undefined || product.reviewsEnabled === true;
}

/** Read the private store policy. Infrastructure or configuration failures disable review reads. */
export async function loadStoreProductReviewsEnabled(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<boolean> {
  return (await loadStoreProductReviewSettings(storage)).enabled;
}

/** Read the private review policy. Infrastructure failures disable public review behavior. */
export async function loadStoreProductReviewSettings(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<ProductReviewSettings> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    return failClosedReviewSettings;
  }

  try {
    const setting = await source.getDocument(
      storeSettingsCollection.name,
      STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    );
    return storeProductReviewSettingsFromRecord(setting);
  } catch {
    return failClosedReviewSettings;
  }
}

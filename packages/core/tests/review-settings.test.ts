import { expect, it } from "vite-plus/test";
import {
  loadStoreProductReviewsEnabled,
  productReviewsEnabledFromDocument,
  storeProductReviewsEnabledFromRecord,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
} from "../src/review-settings.ts";

it("defaults missing store and product review settings to enabled", async () => {
  expect(storeProductReviewsEnabledFromRecord(null)).toBe(true);
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "yes" },
      deletedAt: null,
    }),
  ).toBe(true);
  expect(productReviewsEnabledFromDocument({})).toBe(true);
  expect(productReviewsEnabledFromDocument({ reviewsEnabled: true })).toBe(true);
  await expect(loadStoreProductReviewsEnabled({ getDocument: async () => null })).resolves.toBe(
    true,
  );
});

it("fails closed for disabled, invalid, or unreadable settings", async () => {
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "no" },
      deletedAt: null,
    }),
  ).toBe(false);
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "sometimes" },
      deletedAt: null,
    }),
  ).toBe(false);
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: "other-setting", valueJson: "yes" },
      deletedAt: null,
    }),
  ).toBe(false);
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "no" },
      deletedAt: "2026-12-18T00:00:00.000Z",
    }),
  ).toBe(true);
  expect(productReviewsEnabledFromDocument({ reviewsEnabled: false })).toBe(false);
  expect(productReviewsEnabledFromDocument({ reviewsEnabled: "no" })).toBe(false);
  await expect(
    loadStoreProductReviewsEnabled({
      getDocument: async () => {
        throw new Error("offline");
      },
    }),
  ).resolves.toBe(false);
});

import { expect, it } from "vite-plus/test";
import {
  loadStoreProductReviewSettings,
  loadStoreProductReviewsEnabled,
  productReviewsEnabledFromDocument,
  storeProductReviewSettingsFromRecord,
  storeProductReviewsEnabledFromRecord,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
} from "../src/review-settings.ts";

it("defaults missing store and product review settings to enabled", async () => {
  expect(storeProductReviewsEnabledFromRecord(null)).toBe(true);
  expect(storeProductReviewSettingsFromRecord(null)).toEqual({
    enabled: true,
    verifiedOwnersOnly: true,
    showVerifiedOwnerLabel: true,
    ratingsEnabled: true,
    ratingRequired: true,
    reviewRequestsEnabled: false,
    reviewRequestDelayDays: 7,
  });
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
  await expect(loadStoreProductReviewSettings({ getDocument: async () => null })).resolves.toEqual({
    enabled: true,
    verifiedOwnersOnly: true,
    showVerifiedOwnerLabel: true,
    ratingsEnabled: true,
    ratingRequired: true,
    reviewRequestsEnabled: false,
    reviewRequestDelayDays: 7,
  });
});

it("fails closed for disabled, invalid, or unreadable settings", async () => {
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "no" },
      deletedAt: null,
    }),
  ).toBe(false);
  expect(
    storeProductReviewSettingsFromRecord({
      doc: {
        key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
        valueJson: JSON.stringify({
          enabled: true,
          verifiedOwnersOnly: false,
          showVerifiedOwnerLabel: false,
        }),
      },
      deletedAt: null,
    }),
  ).toEqual({
    enabled: true,
    verifiedOwnersOnly: false,
    showVerifiedOwnerLabel: false,
    ratingsEnabled: true,
    ratingRequired: true,
    reviewRequestsEnabled: false,
    reviewRequestDelayDays: 7,
  });
  expect(
    storeProductReviewSettingsFromRecord({
      doc: {
        key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
        valueJson: JSON.stringify({
          enabled: true,
          verifiedOwnersOnly: false,
          showVerifiedOwnerLabel: false,
        }),
      },
      deletedAt: null,
    }),
  ).toEqual({
    enabled: true,
    verifiedOwnersOnly: false,
    showVerifiedOwnerLabel: false,
    ratingsEnabled: true,
    ratingRequired: true,
    reviewRequestsEnabled: false,
    reviewRequestDelayDays: 7,
  });
  expect(
    storeProductReviewsEnabledFromRecord({
      doc: { key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY, valueJson: "sometimes" },
      deletedAt: null,
    }),
  ).toBe(false);
  expect(
    storeProductReviewSettingsFromRecord({
      doc: {
        key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
        valueJson: JSON.stringify({ enabled: true, verifiedOwnersOnly: false }),
      },
      deletedAt: null,
    }),
  ).toMatchObject({
    enabled: false,
    verifiedOwnersOnly: true,
    showVerifiedOwnerLabel: false,
    ratingsEnabled: false,
  });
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
  await expect(
    loadStoreProductReviewSettings({
      getDocument: async () => {
        throw new Error("offline");
      },
    }),
  ).resolves.toMatchObject({ enabled: false, verifiedOwnersOnly: true, ratingsEnabled: false });
});

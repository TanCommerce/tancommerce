import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { storeSettingsCollection } from "../src/collections/index.ts";
import {
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
} from "../src/review-settings.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("saves the private store-wide review setting with a revision check", async () => {
  const initialResponse = await op("tancommerceGetProductReviewSettings", { token: staff });
  expect(initialResponse.status).toBe(200);
  expect(await initialResponse.json()).toEqual({
    result: {
      enabled: true,
      verifiedOwnersOnly: true,
      showVerifiedOwnerLabel: true,
      ratingsEnabled: true,
      ratingRequired: true,
      reviewRequestsEnabled: false,
      reviewRequestDelayDays: 7,
      revision: 0,
      pendingReviewCount: 0,
      reviewRequestsAvailable: false,
    },
  });

  const saveResponse = await op("tancommerceSaveProductReviewSettings", {
    token: staff,
    method: "POST",
    input: { enabled: false, expectedRevision: 0 },
  });
  expect(saveResponse.status, await saveResponse.clone().text()).toBe(200);
  expect(await saveResponse.json()).toEqual({
    result: {
      enabled: false,
      verifiedOwnersOnly: true,
      showVerifiedOwnerLabel: true,
      ratingsEnabled: true,
      ratingRequired: true,
      reviewRequestsEnabled: false,
      reviewRequestDelayDays: 7,
      revision: 1,
      reviewRequestsAvailable: false,
    },
  });

  const record = await (
    await getStorage()
  ).getDocument(storeSettingsCollection.name, STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID);
  expect(record?.doc).toMatchObject({
    key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
    valueJson: JSON.stringify({
      enabled: false,
      verifiedOwnersOnly: true,
      showVerifiedOwnerLabel: true,
      ratingsEnabled: true,
      ratingRequired: true,
      reviewRequestsEnabled: false,
      reviewRequestDelayDays: 7,
    }),
    published: false,
  });

  const policySaveResponse = await op("tancommerceSaveProductReviewSettings", {
    token: staff,
    method: "POST",
    input: {
      enabled: true,
      verifiedOwnersOnly: false,
      showVerifiedOwnerLabel: false,
      ratingsEnabled: false,
      ratingRequired: false,
      expectedRevision: 1,
    },
  });
  expect(policySaveResponse.status).toBe(200);
  expect(await policySaveResponse.json()).toEqual({
    result: {
      enabled: true,
      verifiedOwnersOnly: false,
      showVerifiedOwnerLabel: false,
      ratingsEnabled: false,
      ratingRequired: false,
      reviewRequestsEnabled: false,
      reviewRequestDelayDays: 7,
      revision: 2,
      reviewRequestsAvailable: false,
    },
  });

  const staleResponse = await op("tancommerceSaveProductReviewSettings", {
    token: staff,
    method: "POST",
    input: { enabled: true, expectedRevision: 0 },
  });
  expect(staleResponse.status).toBe(409);

  const currentResponse = await op("tancommerceGetProductReviewSettings", { token: staff });
  expect(await currentResponse.json()).toEqual({
    result: {
      enabled: true,
      verifiedOwnersOnly: false,
      showVerifiedOwnerLabel: false,
      ratingsEnabled: false,
      ratingRequired: false,
      reviewRequestsEnabled: false,
      reviewRequestDelayDays: 7,
      revision: 2,
      pendingReviewCount: 0,
      reviewRequestsAvailable: false,
    },
  });
});

it("denies unauthenticated and non-staff review setting access", async () => {
  const anonymous = await op("tancommerceGetProductReviewSettings");
  expect(anonymous.status).toBe(403);

  const anonymousSave = await op("tancommerceSaveProductReviewSettings", {
    method: "POST",
    input: { enabled: false, expectedRevision: 0 },
  });
  expect(anonymousSave.status).toBe(403);

  const readOnly = await op("tancommerceGetProductReviewSettings", { token: viewer });
  expect(readOnly.status).toBe(403);

  const deniedSave = await op("tancommerceSaveProductReviewSettings", {
    token: viewer,
    method: "POST",
    input: { enabled: false, expectedRevision: 0 },
  });
  expect(deniedSave.status).toBe(403);
});

it("rejects batch and composite storage before saving review settings", async () => {
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  const transaction = vi.spyOn(storage, "transaction");

  try {
    for (const transactionMode of ["batch", "composite"] as const) {
      Object.defineProperty(storage, "transactionMode", {
        configurable: true,
        value: transactionMode,
      });
      const response = await op("tancommerceSaveProductReviewSettings", {
        token: staff,
        method: "POST",
        input: { enabled: false, expectedRevision: 0 },
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
      expect(transaction).not.toHaveBeenCalled();
    }
  } finally {
    transaction.mockRestore();
    if (original) {
      Object.defineProperty(storage, "transactionMode", original);
    } else {
      Reflect.deleteProperty(storage, "transactionMode");
    }
  }
});

it("fails closed when staff enable review requests without a configured delivery boundary", async () => {
  const response = await op("tancommerceSaveProductReviewSettings", {
    token: staff,
    method: "POST",
    input: {
      enabled: true,
      ratingsEnabled: true,
      reviewRequestsEnabled: true,
      expectedRevision: 0,
    },
  });

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(await response.json()).toMatchObject({
    error: {
      code: "NOT_CONFIGURED",
      message: expect.stringContaining("durable CMS event scheduling"),
    },
  });
  const record = await (
    await getStorage()
  ).getDocument(storeSettingsCollection.name, STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID);
  expect(record).toBeNull();
});

it("counts pending reviews without counting approved, rejected, or spam reviews", async () => {
  await commitDocument("product", "reviewed-product", { title: "Product", published: true });
  for (const [id, status] of [
    ["first", "pending"],
    ["second", "pending"],
    ["approved", "approved"],
    ["rejected", "rejected"],
    ["spam", "spam"],
  ] as const) {
    await commitDocument("review", id, {
      product: "reviewed-product",
      title: id,
      status,
      published: false,
    });
  }
  const response = await op("tancommerceGetProductReviewSettings", { token: staff });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { pendingReviewCount: 2 } });

  await commitDocument("review", "first", {
    product: "reviewed-product",
    title: "first",
    status: "approved",
    published: false,
  });
  expect(
    await (await op("tancommerceGetProductReviewSettings", { token: staff })).json(),
  ).toMatchObject({ result: { pendingReviewCount: 1 } });
});

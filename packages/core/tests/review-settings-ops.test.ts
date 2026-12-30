import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { readCatalogProductReviews } from "../src/catalog.ts";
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

const queue = (token?: string, input?: object) =>
  op("tancommerceListProductReviewsForModeration", { token, input: input ?? {} });

it("restricts the moderation queue and filters and pages private review metadata", async () => {
  for (const token of [undefined, viewer]) {
    expect((await queue(token)).status).toBe(403);
  }
  await commitDocument("product", "queue-product", { title: "Queue product", published: true });
  await commitDocument("product", "other-product", { title: "Other product", published: true });
  for (let index = 0; index < 26; index++) {
    const id = "review-" + String(index).padStart(2, "0");
    await commitDocument("review", id, {
      product: index < 2 ? "other-product" : "queue-product",
      title: id,
      status: "pending",
      rating: index === 2 ? 4 : 5,
      verifiedBuyer: index === 3 || index === 4,
      submittedAt: index === 3 ? "2026-12-28T00:00:00.000Z" : "2026-12-29T00:00:00.000Z",
      authorKey: "private-review-owner",
      orderId: "private-order-id",
      body: "Private review text",
      published: false,
    });
  }
  await commitDocument("review", "approved-queue-review", {
    product: "queue-product",
    status: "approved",
    published: true,
  });
  const first = await queue(staff);
  expect(first.status).toBe(200);
  const firstBody = await first.text();
  expect(firstBody).not.toMatch(/private-review-owner|private-order-id|Private review text/);
  expect(JSON.parse(firstBody)).toMatchObject({
    result: { total: 26, nextOffset: 25 },
  });
  expect(await (await queue(staff, { offset: 25 })).json()).toMatchObject({
    result: { total: 26, nextOffset: null, reviews: [{ id: "review-25" }] },
  });
  const matches = await queue(staff, {
    product: "queue-product",
    rating: 5,
    verifiedOnly: true,
    from: "2026-12-28",
    through: "2026-12-28",
  });
  expect(matches.status).toBe(200);
  expect(await matches.json()).toMatchObject({
    result: { total: 1, reviews: [{ id: "review-03", verifiedBuyer: true }] },
  });
  expect(await (await queue(staff, { status: "approved" })).json()).toMatchObject({
    result: { total: 1, reviews: [{ id: "approved-queue-review" }] },
  });
  expect((await queue(staff, { from: "2026-12-29", through: "2026-12-28" })).status).toBe(400);
});

const moderate = (token: string | undefined, input: object) =>
  op("tancommerceModerateProductReviews", { token, method: "POST", input });

it("publishes and withdraws bulk decisions while skipping stale or missing reviews", async () => {
  const product = "moderated-product";
  await commitDocument("product", product, { title: "Product", published: true });
  for (const id of ["first", "second", "stale"]) {
    await commitDocument("review", id, {
      product,
      title: id,
      body: "Review content",
      rating: 5,
      status: "pending",
      published: false,
    });
  }
  const storage = await getStorage();
  const revision = async (id: string) =>
    Number((await storage.getDocument("review", id))?.doc._revision);
  const selected = await Promise.all(
    ["first", "second", "stale"].map(async (id) => ({
      id,
      revision: await revision(id),
    })),
  );
  await commitDocument("review", "stale", {
    product,
    title: "Edited by staff",
    rating: 3,
    status: "pending",
    published: false,
  });
  const approve = { status: "approved", reviews: [...selected, { id: "absent", revision: 1 }] };
  expect((await moderate(undefined, approve)).status).toBe(403);
  expect((await moderate(viewer, approve)).status).toBe(403);
  expect(
    (await moderate(staff, { status: "approved", reviews: [selected[0], selected[0]] })).status,
  ).toBe(400);
  const result = await moderate(staff, approve);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({
    result: {
      updated: 2,
      skipped: 2,
      results: [
        { id: "first", status: "updated" },
        { id: "second", status: "updated" },
        { id: "stale", status: "changed" },
        { id: "absent", status: "unavailable" },
      ],
    },
  });
  expect(await (await moderate(staff, approve)).json()).toEqual({
    result: {
      updated: 0,
      skipped: 4,
      results: [
        { id: "first", status: "changed" },
        { id: "second", status: "changed" },
        { id: "stale", status: "changed" },
        { id: "absent", status: "unavailable" },
      ],
    },
  });
  expect((await storage.getDocument("review", "stale"))?.doc).toMatchObject({
    status: "pending",
    rating: 3,
  });
  expect(await readCatalogProductReviews(product)).toMatchObject({
    total: 2,
    items: expect.arrayContaining([
      expect.objectContaining({ id: "first" }),
      expect.objectContaining({ id: "second" }),
    ]),
  });
  for (const [id, status] of [
    ["first", "spam"],
    ["second", "pending"],
  ] as const) {
    const response = await moderate(staff, {
      status,
      reviews: [{ id, revision: await revision(id) }],
    });
    expect(await response.json()).toEqual({
      result: { updated: 1, skipped: 0, results: [{ id, status: "updated" }] },
    });
    expect((await storage.getDocument("review", id))?.doc).toMatchObject({
      status,
      published: false,
    });
  }
  expect(await readCatalogProductReviews(product)).toMatchObject({ total: 0, items: [] });
});

import {
  actAs,
  accessContext,
  commitDocument,
  getAs,
  listAs,
  publicContext,
  saveAs,
  systemContext,
} from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { browseCatalog, readCatalogProduct, readCatalogProductReviews } from "../src/catalog.ts";
import { reviewCollection } from "../src/collections/index.ts";
import {
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
} from "../src/review-settings.ts";
import {
  confirm,
  context,
  confirmShopper,
  checkoutStatus,
  getQuoteVersion,
  op,
  otherShopper,
  owner,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
  checkoutEvent,
  writeVariant,
} from "./checkout-fixture.ts";

const resultSchema = z.object({
  result: z.object({
    id: z.string(),
    status: z.literal("pending"),
    verifiedBuyer: z.literal(true),
  }),
});

async function createPaidOrder(token = owner) {
  expect((await setItem(token, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(token);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("The confirmed checkout attempt is missing.");
  }
  const quote = z
    .object({
      currency: z.string(),
      payableAmount: z.int(),
      items: z.array(z.object({ productId: z.string(), variantId: z.string(), quantity: z.int() })),
    })
    .parse(attempt.doc.quote);
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: checkout.id,
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      status: "paid",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, paymentStatus: "paid", reservationState: "consumed" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  return checkout.id;
}

async function addApprovedReview() {
  await commitDocument(
    reviewCollection.name,
    "existing-approved-review",
    {
      product: "mug",
      title: "A useful mug",
      body: "It fits well.",
      rating: 4,
      status: "approved",
      verifiedBuyer: true,
      submittedAt: "2026-12-18T10:00:00.000Z",
      published: true,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
}

async function disableStoreProductReviews() {
  await commitDocument(
    "store_settings",
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    {
      key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
      valueJson: "no",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
}

type ReviewSubmissionInput = {
  productId?: string;
  rating?: number;
  title?: string;
  body?: string;
  status?: string;
  published?: boolean;
  verifiedBuyer?: boolean;
};

function submit(token: string | undefined, input: ReviewSubmissionInput = {}) {
  const reviewInput: ReviewSubmissionInput = {
    productId: "mug",
    rating: 5,
    title: "Worth the wait",
    body: "Fits well.",
    ...input,
  };
  if (Object.hasOwn(input, "rating") && input.rating === undefined) {
    delete reviewInput.rating;
  }
  return op("tancommerceSubmitProductReview", {
    token,
    method: "POST",
    input: reviewInput,
  });
}

async function setReviewRatingPolicy(ratingsEnabled: boolean, ratingRequired: boolean) {
  const current = await getAs(context, {
    collection: "store_settings",
    id: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  });
  await commitDocument(
    "store_settings",
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    {
      key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
      valueJson: JSON.stringify({
        enabled: true,
        verifiedOwnersOnly: false,
        showVerifiedOwnerLabel: true,
        ratingsEnabled,
        ratingRequired,
      }),
      published: false,
    },
    {
      ctx: context,
      expectedRevision: current ? z.int().positive().parse(current.doc._revision) : 0,
      expectedPendingVersion: 0,
    },
  );
}

it("accepts an eligible purchase as private pending feedback for native staff moderation", async () => {
  await createPaidOrder();

  const response = await submit(owner);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = resultSchema.parse(await response.json()).result;
  const review = await getAs(systemContext("inspect review submission test record"), {
    collection: reviewCollection.name,
    id: result.id,
  });
  expect(review?.doc).toMatchObject({
    product: "mug",
    title: "Worth the wait",
    body: "Fits well.",
    rating: 5,
    status: "pending",
    verifiedBuyer: true,
    published: false,
  });
  expect(typeof review?.doc.authorKey).toBe("string");
  expect((await readCatalogProduct("mug"))?.ratingSummary).toBeUndefined();
  await expect(
    listAs(publicContext(), { collection: reviewCollection.name }),
  ).resolves.toMatchObject({
    items: [],
  });

  if (!review) {
    throw new Error("The pending review is missing.");
  }
  await commitDocument(
    reviewCollection.name,
    result.id,
    { ...review.doc, status: "approved", published: true },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(review.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect((await readCatalogProduct("mug"))?.ratingSummary).toEqual({ averageRating: 5, count: 1 });
  const publicRows = await listAs(publicContext(), { collection: reviewCollection.name });
  expect(publicRows.items).toHaveLength(1);
  expect(publicRows.items[0]?.doc).not.toHaveProperty("body");
  expect(publicRows.items[0]?.doc).not.toHaveProperty("authorKey");
  expect(publicRows.items[0]?.doc).not.toHaveProperty("verifiedBuyer");
});

it("lets CMS editors approve and publish reviews while rejecting unsafe publication", async () => {
  await createPaidOrder();

  const pendingResponse = await submit(owner);
  expect(pendingResponse.status).toBe(200);
  const { result } = resultSchema.parse(await pendingResponse.json());
  const editor = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "editor",
      user: { id: "review-editor" },
      permissions: ["content.read", "content.write", "content.publish", "review.decide"],
    },
  });

  const approved = await saveAs(editor, {
    collection: reviewCollection.name,
    id: result.id,
    doc: { status: "approved", published: true },
    publish: true,
  });
  expect(approved.doc).toMatchObject({ status: "approved", published: true });
  expect((await readCatalogProduct("mug"))?.ratingSummary).toEqual({ averageRating: 5, count: 1 });
  const publicRows = await listAs(publicContext(), { collection: reviewCollection.name });
  expect(publicRows.items).toHaveLength(1);
  expect(publicRows.items[0]?.doc).not.toHaveProperty("body");
  expect(publicRows.items[0]?.doc).not.toHaveProperty("authorKey");

  await createPaidOrder(otherShopper);
  const secondResponse = await submit(otherShopper);
  expect(secondResponse.status).toBe(200);
  const second = resultSchema.parse(await secondResponse.json()).result;
  await expect(
    actAs(editor, {
      collection: reviewCollection.name,
      id: second.id,
      action: "publish",
    }),
  ).rejects.toBeDefined();
  await expect(
    saveAs(editor, {
      collection: reviewCollection.name,
      id: second.id,
      doc: { published: true },
      publish: true,
    }),
  ).rejects.toThrow("Only approved reviews can be published.");
  expect(
    await getAs(systemContext("inspect pending review after blocked publication"), {
      collection: reviewCollection.name,
      id: second.id,
    }),
  ).toMatchObject({ doc: { status: "pending", published: false } });

  await expect(
    saveAs(editor, {
      collection: reviewCollection.name,
      id: result.id,
      doc: { status: "rejected", published: true },
      publish: true,
    }),
  ).rejects.toThrow("Only approved reviews can be published.");
  await expect(
    saveAs(publicContext(), {
      collection: reviewCollection.name,
      id: result.id,
      doc: { status: "rejected" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

  const rejected = await saveAs(editor, {
    collection: reviewCollection.name,
    id: result.id,
    doc: { status: "rejected", published: false },
  });
  expect(rejected.doc).toMatchObject({ status: "rejected", published: false });
  expect((await readCatalogProduct("mug"))?.ratingSummary).toBeUndefined();

  expect(
    await getAs(systemContext("inspect review after rejected moderation writes"), {
      collection: reviewCollection.name,
      id: result.id,
    }),
  ).toMatchObject({ doc: { status: "rejected", published: false } });
});

it("accepts a review after a signed Stripe checkout settles the matching product order", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  if (!session) {
    throw new Error("Stripe checkout did not create a session.");
  }
  stripe.capture(session);
  const body = checkoutEvent("evt_reviewpurchase", session);
  expect((await webhook(body)).status).toBe(204);
  expect(await listAs(context, { collection: "payment_confirmation" })).toMatchObject({
    items: [{ doc: { processingState: "processed" } }],
  });
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", orderId: checkout.id },
  });
  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: { paymentStatus: "paid", items: [{ productId: "mug" }] },
  });
  expect(await getAs(context, { collection: "checkout_attempt", id: checkout.id })).toMatchObject({
    doc: { paymentStatus: "paid", reservationState: "consumed" },
  });
  expect((await submit(owner)).status).toBe(200);
});

it("denies shoppers without a matching paid purchase and requests without a shopper session", async () => {
  await createPaidOrder();
  expect((await submit(otherShopper)).status).toBe(403);
  expect((await submit(undefined)).status).toBe(401);
  await expect(
    listAs(systemContext("count reviews after rejected submissions"), {
      collection: reviewCollection.name,
    }),
  ).resolves.toMatchObject({ items: [] });
});

it("allows unverified pending reviews only by policy and can hide verified-owner labels", async () => {
  await commitDocument(
    "store_settings",
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    {
      key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
      valueJson: JSON.stringify({
        enabled: true,
        verifiedOwnersOnly: false,
        showVerifiedOwnerLabel: false,
      }),
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );

  const response = await submit(otherShopper);
  expect(response.status, await response.clone().text()).toBe(200);
  const body = z
    .object({
      result: z.object({
        id: z.string(),
        status: z.literal("pending"),
        verifiedBuyer: z.boolean(),
      }),
    })
    .parse(await response.json());
  expect(body.result.verifiedBuyer).toBe(false);
  expect(
    await getAs(systemContext("inspect unverified pending review"), {
      collection: reviewCollection.name,
      id: body.result.id,
    }),
  ).toMatchObject({ doc: { status: "pending", verifiedBuyer: false, published: false } });
  await expect(readCatalogProductReviews("mug")).resolves.toMatchObject({ items: [], total: 0 });

  await addApprovedReview();
  const publicReviews = await readCatalogProductReviews("mug");
  expect(publicReviews.items).toHaveLength(1);
  expect(publicReviews.items[0]).not.toHaveProperty("verifiedBuyer");

  await commitDocument(
    "store_settings",
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    {
      key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
      valueJson: JSON.stringify({
        enabled: true,
        verifiedOwnersOnly: true,
        showVerifiedOwnerLabel: true,
      }),
      published: false,
    },
    { ctx: context, expectedRevision: 1, expectedPendingVersion: 0 },
  );
  expect((await submit(owner)).status).toBe(403);
});

it("requires ratings by default and allows unrated reviews only when the store makes ratings optional", async () => {
  await createPaidOrder();
  expect((await submit(owner, { rating: undefined })).status).toBe(400);

  await setReviewRatingPolicy(true, false);
  const unratedResponse = await submit(otherShopper, { rating: undefined });
  expect(unratedResponse.status, await unratedResponse.clone().text()).toBe(200);
  const unrated = z
    .object({ result: z.object({ id: z.string(), status: z.literal("pending") }) })
    .parse(await unratedResponse.json()).result;
  expect(
    await getAs(systemContext("inspect optional unrated pending review"), {
      collection: reviewCollection.name,
      id: unrated.id,
    }),
  ).toMatchObject({ doc: { status: "pending", body: "Fits well." } });
  expect(
    await getAs(systemContext("inspect optional unrated pending review"), {
      collection: reviewCollection.name,
      id: unrated.id,
    }),
  ).toMatchObject({ doc: { rating: 0 } });

  const unratedRecord = await getAs(context, { collection: reviewCollection.name, id: unrated.id });
  if (!unratedRecord) {
    throw new Error("The optional unrated review is missing.");
  }
  await commitDocument(
    reviewCollection.name,
    unrated.id,
    { ...unratedRecord.doc, status: "approved", published: true },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(unratedRecord.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const publicPage = await readCatalogProductReviews("mug");
  expect(publicPage).toMatchObject({ ratingsEnabled: true, ratingRequired: false, total: 1 });
  expect(publicPage.items[0]).not.toHaveProperty("rating");
  expect((await readCatalogProduct("mug"))?.ratingSummary).toBeUndefined();

  const ratedResponse = await submit(owner);
  expect(ratedResponse.status).toBe(200);
  const rated = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await ratedResponse.json());
  const ratedRecord = await getAs(context, {
    collection: reviewCollection.name,
    id: rated.result.id,
  });
  if (!ratedRecord) {
    throw new Error("The rated review is missing.");
  }
  await commitDocument(
    reviewCollection.name,
    rated.result.id,
    { ...ratedRecord.doc, status: "approved", published: true },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(ratedRecord.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect((await readCatalogProduct("mug"))?.ratingSummary).toEqual({
    averageRating: 5,
    count: 1,
  });
});

it("omits star ratings when disabled and rejects caller-supplied ratings", async () => {
  await createPaidOrder();
  await addApprovedReview();
  await setReviewRatingPolicy(false, true);

  const unratedResponse = await submit(otherShopper, { rating: undefined });
  expect(unratedResponse.status, await unratedResponse.clone().text()).toBe(200);
  const unrated = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await unratedResponse.json());
  expect(
    await getAs(context, { collection: reviewCollection.name, id: unrated.result.id }),
  ).toMatchObject({ doc: { rating: 0 } });
  expect((await submit(owner, { productId: "mug", rating: 5 })).status).toBe(400);

  const record = await getAs(context, { collection: reviewCollection.name, id: unrated.result.id });
  if (!record) {
    throw new Error("The unrated review is missing.");
  }
  await commitDocument(
    reviewCollection.name,
    unrated.result.id,
    { ...record.doc, status: "approved", published: true },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(record.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const reviews = await readCatalogProductReviews("mug");
  expect(reviews).toMatchObject({ reviewsEnabled: true, ratingsEnabled: false, total: 2 });
  expect(reviews.items.every((review) => !Object.hasOwn(review, "rating"))).toBe(true);
  expect((await readCatalogProduct("mug"))?.ratingSummary).toBeUndefined();
});

it("disables review display, ratings, and submission when the store setting is off", async () => {
  await createPaidOrder();
  await addApprovedReview();
  await disableStoreProductReviews();

  const product = await readCatalogProduct("mug");
  expect(product).toMatchObject({ reviewsEnabled: false });
  expect(product).not.toHaveProperty("ratingSummary");
  const catalog = await browseCatalog({ page: 1, pageSize: 12 });
  expect(catalog.items.find(({ id }) => id === "mug")).not.toHaveProperty("ratingSummary");
  await expect(readCatalogProductReviews("mug")).resolves.toMatchObject({
    total: 0,
    items: [],
  });
  expect((await submit(owner)).status).toBe(403);
});

it("uses the native product editor switch and keeps its field private from public CMS reads", async () => {
  await createPaidOrder();
  await addApprovedReview();
  const productEditor = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "editor",
      user: { id: "product-editor" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });

  const saved = await saveAs(productEditor, {
    collection: "product",
    id: "mug",
    doc: { reviewsEnabled: false, published: true },
    publish: true,
  });
  expect(saved.doc).toMatchObject({ reviewsEnabled: false, published: true });
  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "mug",
    populate: false,
  });
  expect(publicProduct?.doc).not.toHaveProperty("reviewsEnabled");
  const product = await readCatalogProduct("mug");
  expect(product).toMatchObject({ reviewsEnabled: false });
  expect(product).not.toHaveProperty("ratingSummary");
  const catalog = await browseCatalog({ page: 1, pageSize: 12 });
  expect(catalog.items.find(({ id }) => id === "mug")).not.toHaveProperty("ratingSummary");
  expect((await submit(owner)).status).toBe(403);
});

it("rejects invalid store review settings through the CMS write contract", async () => {
  await expect(
    commitDocument(
      "store_settings",
      STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
      {
        key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
        valueJson: "sometimes",
        published: false,
      },
      { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
    ),
  ).rejects.toThrow();
  expect(
    await getAs(context, {
      collection: "store_settings",
      id: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    }),
  ).toBeNull();
});

it("requires settled orders and rejects fully refunded orders", async () => {
  const checkoutId = await createPaidOrder();
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!order) {
    throw new Error("The paid order is missing.");
  }
  await commitDocument(
    "order",
    checkoutId,
    { ...order.doc, status: "refunded", paymentStatus: "refunded" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect((await submit(owner)).status).toBe(403);
});

it("accepts captured partial refunds and completed no-payment-required purchases", async () => {
  const checkoutId = await createPaidOrder();
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!order) {
    throw new Error("The paid order is missing.");
  }
  await commitDocument(
    "order",
    checkoutId,
    { ...order.doc, status: "partially_refunded", paymentStatus: "partially_refunded" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect((await submit(owner)).status).toBe(200);

  await writeVariant("free-review-variant", { product: "mug", priceCents: 0 });
  expect((await setItem(otherShopper, "free-review-variant", 1)).status).toBe(200);
  const response = await confirm(otherShopper, await getQuoteVersion(otherShopper), randomUUID());
  expect(response.status, await response.clone().text()).toBe(200);
  expect((await submit(otherShopper)).status).toBe(200);
});

it("rejects a cancelled order after payment", async () => {
  const checkoutId = await createPaidOrder();
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!order) {
    throw new Error("The paid order is missing.");
  }
  await commitDocument(
    "order",
    checkoutId,
    { ...order.doc, status: "cancelled" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect((await submit(owner)).status).toBe(403);
});

it("rejects forged moderation fields and duplicate submissions", async () => {
  await createPaidOrder();
  expect((await submit(owner, { status: "approved", published: true })).status).toBe(400);
  expect((await submit(owner, { verifiedBuyer: false })).status).toBe(400);
  const responses = await Promise.all([submit(owner), submit(owner)]);
  expect(responses.map(({ status }) => status).sort((left, right) => left - right)).toEqual([
    200, 409,
  ]);
});

it("does not accept reviews for unpublished products or invalid text", async () => {
  await createPaidOrder();
  await commitDocument("product", "mug", { title: "Mug", published: false });
  expect((await submit(owner)).status).toBe(403);
  await commitDocument("product", "mug", { title: "Mug", published: true });
  expect((await submit(owner, { body: "  " })).status).toBe(400);
  expect((await submit(owner, { rating: 6 })).status).toBe(400);
});

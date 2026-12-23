import { randomUUID } from "node:crypto";
import type { CmsOpContext } from "@tanstack/cms-core";
import {
  deleteDocument,
  getStorage,
  listAs,
  commitDocument,
  publicContext,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { productReviewRequestCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { productReviewRequestOps } from "../src/review-request-ops.ts";
import {
  processDueProductReviewRequests,
  readProductReviewRequest,
  scheduleProductReviewRequest,
  submitProductReviewRequest,
} from "../src/review-request.ts";
import {
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
} from "../src/review-settings.ts";
import { confirmShopper, context, op, owner, setItem } from "./checkout-fixture.ts";

const storeId = "tancommerce";
const reviewOptions = {
  urlForToken: (token: string) => `https://store.example.test/review-order#${token}`,
};

beforeEach(() => setMailAdapter(null));
afterEach(() => setMailAdapter(null));

async function enableReviewRequests() {
  await commitDocument(
    "store_settings",
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    {
      key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
      valueJson: JSON.stringify({
        enabled: true,
        verifiedOwnersOnly: true,
        showVerifiedOwnerLabel: true,
        ratingsEnabled: true,
        ratingRequired: true,
        reviewRequestsEnabled: true,
        reviewRequestDelayDays: 1,
      }),
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
}

async function createFulfilledOrder(
  options: {
    store?: string;
    email?: string | null;
    status?: string;
    paymentStatus?: string;
  } = {},
) {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const attempt = await (await getStorage()).getDocument("checkout_attempt", checkout.id);
  if (!attempt) {
    throw new Error("The checkout attempt was not persisted.");
  }
  const quote = z
    .object({ currency: z.string(), payableAmount: z.number().int(), items: z.array(z.unknown()) })
    .parse(attempt.doc.quote);
  if (options.store) {
    await commitDocument(
      "checkout_attempt",
      checkout.id,
      { ...attempt.doc, storeId: options.store },
      {
        ctx: context,
        expectedRevision: z.number().int().positive().parse(attempt.doc._revision),
        expectedPendingVersion: 0,
      },
    );
  }
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: `order-${randomUUID()}`,
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      status: options.status ?? "fulfilled",
      paymentStatus: options.paymentStatus ?? "paid",
      fulfillmentStatus: "ready",
      ...(options.email === null
        ? null
        : { customerEmail: options.email ?? "shopper@example.test" }),
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    {
      ...attempt.doc,
      ...(options.store ? { storeId: options.store } : null),
      paymentStatus: "paid",
      reservationState: "consumed",
    },
    {
      ctx: context,
      expectedRevision:
        z.number().int().positive().parse(attempt.doc._revision) + Number(Boolean(options.store)),
      expectedPendingVersion: 0,
    },
  );
  return checkout.id;
}

async function requestForOrder(orderId: string) {
  const page = await (
    await getStorage()
  ).queryDocuments({
    collections: [productReviewRequestCollection.name],
    where: [{ field: "orderId", value: orderId, scalar: true }],
    limit: 2,
  });
  if (page.items.length !== 1) {
    throw new Error("The scheduled review request was not persisted.");
  }
  return page.items[0].doc;
}

it("sends only due eligible requests with a fragment token and accepts scoped review updates", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder();
  const scheduled = await scheduleProductReviewRequest(storeId, orderId, 1000);
  expect(scheduled).toEqual({ status: "scheduled", dueAt: 86_401_000 });
  expect(
    (await listAs(publicContext(), { collection: productReviewRequestCollection.name })).items,
  ).toHaveLength(0);

  const send = vi.fn(async (message: MailMessage) => {
    void message;
    return {};
  });
  setMailAdapter({ send });
  await expect(
    processDueProductReviewRequests(storeId, reviewOptions, { now: 86_400_999 }),
  ).resolves.toEqual({ sent: 0, cancelled: 0, retried: 0, skipped: 0 });
  expect(send).not.toHaveBeenCalled();

  await expect(
    processDueProductReviewRequests(storeId, reviewOptions, { now: 86_401_000 }),
  ).resolves.toEqual({ sent: 1, cancelled: 0, retried: 0, skipped: 0 });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "shopper@example.test",
      idempotencyKey: expect.stringMatching(/^tancommerce-review-request-/),
      text: expect.stringMatching(
        /https:\/\/store\.example\.test\/review-order#[-_A-Za-z0-9]{40,100}/,
      ),
    }),
  );
  const sentMessage = send.mock.calls[0]?.[0];
  if (!sentMessage) {
    throw new Error("The review request email was not sent.");
  }
  const token = new URL(sentMessage.text.match(/https?:[^\s]+/)?.[0] ?? "").hash.slice(1);
  expect(token).toHaveLength(43);

  const read = await readProductReviewRequest(storeId, token);
  expect(read.status).toBe("ready");
  expect(read.items).toEqual([
    expect.objectContaining({ productId: "mug", variantId: "sand", title: "Mug", sku: "SAND" }),
  ]);
  expect(JSON.stringify(read)).not.toContain("shopper@example.test");
  const publicRead = await op("tancommerceGetOrderReviewRequest", {
    method: "POST",
    input: { token },
  });
  expect(publicRead.status).toBe(200);
  expect(await publicRead.json()).toMatchObject({
    result: { status: "ready", items: [expect.objectContaining({ variantId: "sand" })] },
  });
  expect(
    await op("tancommerceGetOrderReviewRequest", {
      method: "POST",
      input: { token: "short" },
    }),
  ).toMatchObject({ status: 400 });
  await expect(readProductReviewRequest("another-store", token)).resolves.toEqual({
    status: "unavailable",
    items: [],
  });

  await expect(
    submitProductReviewRequest(storeId, token, [{ variantId: "sand", rating: 5 }]),
  ).resolves.toEqual({ status: "complete", submitted: 1 });
  const completed = await requestForOrder(orderId);
  expect(completed).toMatchObject({ status: "completed", published: false });
  const records = await (
    await getStorage()
  ).queryDocuments({
    collections: ["review"],
    where: [{ field: "orderId", value: orderId, scalar: true }],
    limit: 10,
  });
  expect(records.items).toHaveLength(1);
  expect(records.items[0]?.doc).toMatchObject({
    product: "mug",
    variantId: "sand",
    orderId,
    rating: 5,
    status: "pending",
    verifiedBuyer: true,
    published: false,
  });
  const review = records.items[0];
  if (!review) {
    throw new Error("The submitted review was not stored.");
  }
  await commitDocument(
    "review",
    review.id,
    { ...review.doc, status: "spam", published: false },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(review.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await expect(readProductReviewRequest(storeId, token)).resolves.toEqual({
    status: "complete",
    items: [],
  });
  await expect(
    submitProductReviewRequest(storeId, token, [{ variantId: "sand", rating: 4 }]),
  ).rejects.toThrow("no longer available");
});

it("rejects agent and API-key sessions from bearer-link operations", async () => {
  const operations = productReviewRequestOps(storeId);
  const baseContext: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  const input = { token: "A".repeat(43) };
  await expect(
    operations[0].run(input, {
      ...baseContext,
      session: { ...baseContext.session, agent: "cms-agent" },
    }),
  ).rejects.toThrow("A customer review link is required.");
  await expect(
    operations[1].run(
      { ...input, items: [], finishRemaining: true },
      { ...baseContext, session: { ...baseContext.session, scope: { apiKeyId: "key" } } },
    ),
  ).rejects.toThrow("A customer review link is required.");
});

it("does not let future retries or active delivery leases block due requests", async () => {
  await enableReviewRequests();
  const coolingDownOrder = await createFulfilledOrder();
  const leasedOrder = await createFulfilledOrder();
  const dueOrder = await createFulfilledOrder();
  await scheduleProductReviewRequest(storeId, coolingDownOrder, 1000);
  await scheduleProductReviewRequest(storeId, leasedOrder, 2000);
  await scheduleProductReviewRequest(storeId, dueOrder, 3000);

  const storage = await getStorage();
  const coolingDown = await storage.queryDocuments({
    collections: [productReviewRequestCollection.name],
    where: [{ field: "orderId", value: coolingDownOrder, scalar: true }],
    limit: 1,
  });
  const leased = await storage.queryDocuments({
    collections: [productReviewRequestCollection.name],
    where: [{ field: "orderId", value: leasedOrder, scalar: true }],
    limit: 1,
  });
  const coolingDownRecord = coolingDown.items[0];
  const leasedRecord = leased.items[0];
  if (!coolingDownRecord || !leasedRecord) {
    throw new Error("The scheduled review requests were not persisted.");
  }
  await commitDocument(
    productReviewRequestCollection.name,
    coolingDownRecord.id,
    { ...coolingDownRecord.doc, nextAttemptAt: 90_000_000 },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(coolingDownRecord.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await commitDocument(
    productReviewRequestCollection.name,
    leasedRecord.id,
    { ...leasedRecord.doc, status: "sending", attempts: 1, leaseUntil: 90_000_000 },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(leasedRecord.doc._revision),
      expectedPendingVersion: 0,
    },
  );

  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  await expect(
    processDueProductReviewRequests(storeId, reviewOptions, { now: 86_404_000, limit: 1 }),
  ).resolves.toEqual({ sent: 1, cancelled: 0, retried: 0, skipped: 0 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(await requestForOrder(coolingDownOrder)).toMatchObject({ status: "queued" });
  expect(await requestForOrder(leasedOrder)).toMatchObject({ status: "sending" });
  expect(await requestForOrder(dueOrder)).toMatchObject({ status: "sent" });
});

it("does not schedule another store's order or send for an order without a verified email", async () => {
  await enableReviewRequests();
  const otherStoreOrder = await createFulfilledOrder({ store: "other-commerce" });
  await expect(scheduleProductReviewRequest(storeId, otherStoreOrder)).resolves.toEqual({
    status: "ineligible",
  });

  const noEmailOrder = await createFulfilledOrder({ email: null });
  await expect(scheduleProductReviewRequest(storeId, noEmailOrder)).resolves.toEqual({
    status: "missing_email",
  });
  expect(
    await (
      await getStorage()
    ).queryDocuments({
      collections: [productReviewRequestCollection.name],
      where: [{ field: "orderId", value: noEmailOrder, scalar: true }],
      limit: 1,
    }),
  ).toMatchObject({ items: [] });
});

it("reports partial refunds as unsupported and prevents email or review submission", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder();
  await scheduleProductReviewRequest(storeId, orderId, 1000);
  const request = await requestForOrder(orderId);

  const storage = await getStorage();
  const order = await storage.getDocument("order", orderId);
  if (!order) {
    throw new Error("The test order was not found.");
  }
  await commitDocument(
    "order",
    orderId,
    { ...order.doc, status: "partially_refunded", paymentStatus: "partially_refunded" },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();

  expect(await requestForOrder(orderId)).toMatchObject({
    status: "skipped",
  });
  await expect(readProductReviewRequest(storeId, String(request.token))).resolves.toEqual({
    status: "unsupported_partial_refund",
    items: [],
  });
  await expect(
    submitProductReviewRequest(storeId, String(request.token), [{ variantId: "sand", rating: 5 }]),
  ).rejects.toThrow(/cannot identify refunded order lines/i);

  const send = vi.fn(async (message: MailMessage) => {
    void message;
    return {};
  });
  setMailAdapter({ send });
  await expect(
    processDueProductReviewRequests(storeId, reviewOptions, { now: 86_401_000 }),
  ).resolves.toMatchObject({ sent: 0 });
  expect(send).not.toHaveBeenCalled();

  const partialFromStart = await createFulfilledOrder({
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
  });
  await expect(scheduleProductReviewRequest(storeId, partialFromStart)).resolves.toEqual({
    status: "unsupported_partial_refund",
  });
});

it("cancels requests when the order is no longer fulfilled and rejects malformed review input", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder();
  await scheduleProductReviewRequest(storeId, orderId, 1000);
  const request = await requestForOrder(orderId);
  expect(request.status).toBe("queued");

  const { cancelProductReviewRequest } = await import("../src/review-request.ts");
  await expect(cancelProductReviewRequest(storeId, orderId)).resolves.toEqual({
    status: "cancelled",
  });
  await expect(readProductReviewRequest(storeId, String(request.token))).resolves.toEqual({
    status: "unavailable",
    items: [],
  });
  await expect(
    submitProductReviewRequest(storeId, String(request.token), [
      { variantId: "not-purchased", rating: 5 },
    ]),
  ).rejects.toThrow(/unavailable|no longer available/i);
});

it("keeps requests queued when mail delivery has no adapter or an unsafe URL", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder();
  await scheduleProductReviewRequest(storeId, orderId, 1000);
  await expect(
    processDueProductReviewRequests(storeId, reviewOptions, { now: 86_401_000 }),
  ).resolves.toMatchObject({ retried: 1, sent: 0 });
  expect(await requestForOrder(orderId)).toMatchObject({ status: "queued", attempts: 0 });

  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  await expect(
    processDueProductReviewRequests(
      storeId,
      { urlForToken: (token) => `http://untrusted.example.test/review-order#${token}` },
      { now: 90_001_000 },
    ),
  ).resolves.toMatchObject({ retried: 1, sent: 0 });
  expect(send).not.toHaveBeenCalled();
  expect(await requestForOrder(orderId)).toMatchObject({ status: "queued", attempts: 0 });
});

it("uses durable CMS document events to queue and cancel invitations on order status changes", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder();
  await runEventDispatch();
  expect(await requestForOrder(orderId)).toMatchObject({ status: "queued", storeId });

  const storage = await getStorage();
  const order = await storage.getDocument("order", orderId);
  if (!order) {
    throw new Error("The test order was not found.");
  }
  await commitDocument(
    "order",
    orderId,
    { ...order.doc, status: "processing", published: false },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(await requestForOrder(orderId)).toMatchObject({ status: "cancelled", storeId });

  const deletedOrderId = await createFulfilledOrder();
  await runEventDispatch();
  expect(await requestForOrder(deletedOrderId)).toMatchObject({ status: "queued", storeId });
  await deleteDocument("order", deletedOrderId);
  await runEventDispatch();
  expect(await requestForOrder(deletedOrderId)).toMatchObject({ status: "cancelled", storeId });
});

it("queues after payment clears on an already fulfilled order and cancels on payment loss", async () => {
  await enableReviewRequests();
  const orderId = await createFulfilledOrder({ paymentStatus: "unpaid" });
  await runEventDispatch();
  expect(
    await (
      await getStorage()
    ).queryDocuments({
      collections: [productReviewRequestCollection.name],
      where: [{ field: "orderId", value: orderId, scalar: true }],
      limit: 1,
    }),
  ).toMatchObject({ items: [] });

  const storage = await getStorage();
  const unpaidOrder = await storage.getDocument("order", orderId);
  if (!unpaidOrder) {
    throw new Error("The test order was not found.");
  }
  await commitDocument(
    "order",
    orderId,
    { ...unpaidOrder.doc, paymentStatus: "paid", published: false },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(unpaidOrder.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(await requestForOrder(orderId)).toMatchObject({ status: "queued", storeId });

  const paidOrder = await storage.getDocument("order", orderId);
  if (!paidOrder) {
    throw new Error("The test order was not found.");
  }
  await commitDocument(
    "order",
    orderId,
    { ...paidOrder.doc, paymentStatus: "failed", published: false },
    {
      ctx: context,
      expectedRevision: z.number().int().positive().parse(paidOrder.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(await requestForOrder(orderId)).toMatchObject({ status: "cancelled", storeId });
});

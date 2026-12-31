import { randomUUID } from "node:crypto";
import { commitDocument, getAs, getStorage, restoreDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { defaultOrderRetentionPolicy } from "../src/order-retention.ts";
import {
  previewOrderTrashRetention,
  trashOrderForRetention,
} from "../src/order-trash-retention.ts";
import type { OrderTrashRetentionAuthorization } from "../src/order-trash-retention.ts";
import { context, op, staff } from "./checkout-fixture.ts";

const statusChangedAt = Date.now() - 3 * 86_400_000;
const authorize: OrderTrashRetentionAuthorization = async ({ store }) => ({
  authorized: store === "tancommerce",
  onHold: false,
  statusChangedAt,
});
const held: OrderTrashRetentionAuthorization = async () => ({
  authorized: true,
  onHold: true,
  statusChangedAt,
});

type OrderOverrides = Partial<{
  paymentStatus: string;
  stripePaymentIntentId: string;
  providerPaymentIdentity: { provider: string; reference: string };
  historicalPayment: { source: string };
  fulfillmentLedger: Array<{ shipment: string }>;
  refundLedger: Array<{ amount: number }>;
  marketplaceSettlementEventId: string;
  salesChannel: string;
}>;

async function setupOrder(extra: OrderOverrides = {}) {
  const policy = await op("tancommerceSaveOrderRetentionSettings", {
    token: staff,
    method: "POST",
    input: {
      expectedVersion: "0",
      policy: { ...defaultOrderRetentionPolicy, pending: { amount: 1, unit: "days" } },
    },
  });
  expect(policy.status).toBe(200);
  const id = randomUUID();
  await commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: id,
      orderNumber: id,
      customerEmail: "shopper@example.test",
      amount: 2300,
      currency: "USD",
      items: [],
      status: "pending",
      paymentStatus: "unpaid",
      fulfillmentStatus: "ready",
      published: false,
      ...extra,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  return { store: "tancommerce", orderId: id, requestId: randomUUID() };
}

it("soft deletes eligible unpaid orders and permits CMS restoration", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderTrashRetention(subject, authorize);
  expect(preview.eligibleAt).toBe(statusChangedAt + 86_400_000);
  const input = { ...subject, previewToken: preview.previewToken };
  await expect(trashOrderForRetention(input, authorize)).resolves.toEqual({ trashed: true });
  const row = await (await getStorage()).getDocument("order", subject.orderId);
  expect(row?.deletedAt).toBeTruthy();
  expect(row?.doc).toMatchObject({ amount: 2300, customerEmail: "shopper@example.test" });
  expect(await getAs(context, { collection: "order", id: subject.orderId })).toBeNull();
  await expect(trashOrderForRetention(input, authorize)).rejects.toThrow("unsupported");
  await restoreDocument("order", subject.orderId, { ctx: context });
  expect((await getAs(context, { collection: "order", id: subject.orderId }))?.doc).toMatchObject({
    status: "pending",
    amount: 2300,
  });
});

it("checks authorization, holds, timestamps and fresh state before trashing", async () => {
  const subject = await setupOrder();
  await expect(
    previewOrderTrashRetention({ ...subject, store: "other" }, authorize),
  ).rejects.toThrow("did not authorize");
  await expect(previewOrderTrashRetention(subject, held)).rejects.toThrow("not eligible");
  await expect(
    previewOrderTrashRetention(subject, async () => ({
      authorized: true,
      onHold: false,
      statusChangedAt: Date.now(),
    })),
  ).rejects.toThrow("not eligible");
  const preview = await previewOrderTrashRetention(subject, authorize);
  const input = { ...subject, previewToken: preview.previewToken };
  await expect(trashOrderForRetention(input, held)).rejects.toThrow("not eligible");
  await expect(
    trashOrderForRetention(input, async () => ({
      authorized: false,
      onHold: false,
      statusChangedAt,
    })),
  ).rejects.toThrow("did not authorize");
  const order = await getAs(context, { collection: "order", id: subject.orderId });
  if (!order) {
    throw new Error("Missing order.");
  }
  await commitDocument(
    "order",
    subject.orderId,
    { ...order.doc, customerNote: "Changed" },
    { ctx: context, expectedRevision: Number(order.doc._revision), expectedPendingVersion: 0 },
  );
  await expect(trashOrderForRetention(input, authorize)).rejects.toThrow("changed");
});

it.each([
  { paymentStatus: "paid" },
  { stripePaymentIntentId: "pi_existing" },
  { providerPaymentIdentity: { provider: "paystack", reference: "existing" } },
  { historicalPayment: { source: "woo" } },
  { fulfillmentLedger: [{ shipment: "existing" }] },
  { refundLedger: [{ amount: 1 }] },
  { marketplaceSettlementEventId: "evt_existing" },
  { salesChannel: "pos" },
])("rejects orders with financial or operational evidence %j", async (extra) => {
  const subject = await setupOrder(extra);
  await expect(previewOrderTrashRetention(subject, authorize)).rejects.toThrow();
});

it("serializes competing trash requests", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderTrashRetention(subject, authorize);
  const input = { ...subject, previewToken: preview.previewToken };
  const results = await Promise.allSettled([
    trashOrderForRetention(input, authorize),
    trashOrderForRetention(input, authorize),
  ]);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
});

it("rejects active checkout attempts and changed policies", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderTrashRetention(subject, authorize);
  const policy = await op("tancommerceSaveOrderRetentionSettings", {
    token: staff,
    method: "POST",
    input: {
      expectedVersion: "1",
      policy: { ...defaultOrderRetentionPolicy, pending: { amount: 2, unit: "days" } },
    },
  });
  expect(policy.status).toBe(200);
  await expect(
    trashOrderForRetention({ ...subject, previewToken: preview.previewToken }, authorize),
  ).rejects.toThrow("changed");
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    {
      storeId: subject.store,
      cartKey: subject.orderId,
      variantIds: [],
      quote: {},
      paymentStatus: "pending",
      reservationState: "held",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await expect(previewOrderTrashRetention(subject, authorize)).rejects.toThrow("unsupported");
});

it("retains released checkout records and binds their revision to the trash preview", async () => {
  const subject = await setupOrder();
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    {
      storeId: subject.store,
      cartKey: subject.orderId,
      expiresAt: Date.now() - 1000,
      variantIds: [],
      quote: {},
      paymentStatus: "expired",
      reservationState: "released",
      customerNote: "Original",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  const preview = await previewOrderTrashRetention(subject, authorize);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: subject.orderId });
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    { ...attempt.doc, customerNote: "Updated" },
    { ctx: context, expectedRevision: Number(attempt.doc._revision), expectedPendingVersion: 0 },
  );
  await expect(
    trashOrderForRetention({ ...subject, previewToken: preview.previewToken }, authorize),
  ).rejects.toThrow("changed");
  const fresh = await previewOrderTrashRetention(subject, authorize);
  await trashOrderForRetention({ ...subject, previewToken: fresh.previewToken }, authorize);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: subject.orderId }))?.doc,
  ).toMatchObject({
    reservationState: "released",
    paymentStatus: "expired",
    customerNote: "Updated",
  });
});

it("rejects released attempts from another store or with provider evidence", async () => {
  const subject = await setupOrder();
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    {
      storeId: "other",
      cartKey: subject.orderId,
      expiresAt: Date.now() - 1000,
      variantIds: [],
      quote: {},
      paymentStatus: "failed",
      reservationState: "released",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await expect(previewOrderTrashRetention(subject, authorize)).rejects.toThrow("unsupported");
  const attempt = await getAs(context, { collection: "checkout_attempt", id: subject.orderId });
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    { ...attempt.doc, storeId: subject.store, providerReferenceKey: "provider-reference" },
    { ctx: context, expectedRevision: Number(attempt.doc._revision), expectedPendingVersion: 0 },
  );
  await expect(previewOrderTrashRetention(subject, authorize)).rejects.toThrow("unsupported");
});

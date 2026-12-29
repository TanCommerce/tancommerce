import { randomUUID } from "node:crypto";
import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { defaultOrderRetentionPolicy } from "../src/order-retention.ts";
import {
  previewOrderContactRetention,
  redactOrderContactForRetention,
} from "../src/order-contact-retention.ts";
import type { OrderContactRetentionAuthorization } from "../src/order-contact-retention.ts";
import { confirmShopper, context, op, owner, setItem, staff } from "./checkout-fixture.ts";

const statusChangedAt = Date.now() - 3 * 86_400_000;
const authorize: OrderContactRetentionAuthorization = async () => ({
  authorized: true,
  onHold: false,
  statusChangedAt,
});
const denied: OrderContactRetentionAuthorization = async () => ({
  authorized: false,
  onHold: false,
  statusChangedAt: 0,
});
const held: OrderContactRetentionAuthorization = async () => ({
  authorized: true,
  onHold: true,
  statusChangedAt: 0,
});

async function setupOrder() {
  const policy = await op("tancommerceSaveOrderRetentionSettings", {
    token: staff,
    method: "POST",
    input: {
      expectedVersion: "0",
      policy: { ...defaultOrderRetentionPolicy, fulfilled: { amount: 1, unit: "days" } },
    },
  });
  expect(policy.status).toBe(200);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner, "Private note");
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    {
      ...attempt.doc,
      paymentStatus: "paid",
      reservationState: "consumed",
      customerEmail: "shopper@example.test",
      customerNote: "Private note",
      shippingDestination: { country: "GB", city: "London" },
      shippingStreet: { line1: "1 Private Street" },
      billingCountry: "GB",
    },
    { ctx: context, expectedRevision: Number(attempt.doc._revision), expectedPendingVersion: 0 },
  );
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: checkout.id,
      customerEmail: "shopper@example.test",
      customerNote: "Private note",
      amount: 2300,
      currency: "USD",
      items: [],
      status: "fulfilled",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
      stripePaymentIntentId: "pi_preserved",
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  return { store: "tancommerce", orderId: checkout.id, requestId: randomUUID() };
}

it("redacts only eligible current checkout contact fields and preserves financial records", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderContactRetention(subject, authorize);
  expect(preview.fields.order).toEqual(["customerEmail", "customerNote"]);
  expect(preview.fields.attempt).toContain("shippingStreet");
  const input = { ...subject, previewToken: preview.previewToken };
  await redactOrderContactForRetention(input, authorize);
  const order = await getAs(context, { collection: "order", id: subject.orderId });
  const attempt = await getAs(context, { collection: "checkout_attempt", id: subject.orderId });
  expect(order?.doc).toMatchObject({
    customerEmail: "",
    customerNote: "",
    amount: 2300,
    currency: "USD",
    stripePaymentIntentId: "pi_preserved",
    status: "fulfilled",
  });
  expect(attempt?.doc).toMatchObject({
    customerEmail: "",
    customerNote: "",
    shippingDestination: {},
    shippingStreet: {},
    billingCountry: "",
    reservationState: "consumed",
  });
  await expect(redactOrderContactForRetention(input, authorize)).rejects.toThrow("changed");
  const empty = await previewOrderContactRetention(subject, authorize);
  expect(empty.fields).toEqual({ order: [], attempt: [] });
  await redactOrderContactForRetention({ ...subject, previewToken: empty.previewToken }, authorize);
});

it("rejects denied, held, wrong-store and stale requests", async () => {
  const subject = await setupOrder();
  await expect(previewOrderContactRetention(subject, denied)).rejects.toThrow("did not authorize");
  await expect(previewOrderContactRetention(subject, held)).rejects.toThrow("not eligible");
  await expect(
    previewOrderContactRetention({ ...subject, store: "other" }, authorize),
  ).rejects.toThrow("unsupported");
  const preview = await previewOrderContactRetention(subject, authorize);
  await expect(
    redactOrderContactForRetention({ ...subject, previewToken: preview.previewToken }, denied),
  ).rejects.toThrow("did not authorize");
  const order = await getAs(context, { collection: "order", id: subject.orderId });
  if (!order) {
    throw new Error("Missing order.");
  }
  await commitDocument(
    "order",
    subject.orderId,
    { ...order.doc, customerNote: "Changed" },
    {
      ctx: context,
      expectedRevision: Number(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await expect(
    redactOrderContactForRetention({ ...subject, previewToken: preview.previewToken }, authorize),
  ).rejects.toThrow("changed");
  expect(
    (await getAs(context, { collection: "order", id: subject.orderId }))?.doc.customerEmail,
  ).toBe("shopper@example.test");
});

it("serializes competing redactions and retains orders with unsettled payments", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderContactRetention(subject, authorize);
  const input = { ...subject, previewToken: preview.previewToken };
  const results = await Promise.allSettled([
    redactOrderContactForRetention(input, authorize),
    redactOrderContactForRetention(input, authorize),
  ]);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);

  const order = await getAs(context, { collection: "order", id: subject.orderId });
  if (!order) {
    throw new Error("Missing order.");
  }
  await commitDocument(
    "order",
    subject.orderId,
    {
      ...order.doc,
      status: "partially_refunded",
      paymentStatus: "partially_refunded",
    },
    {
      ctx: context,
      expectedRevision: Number(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await expect(previewOrderContactRetention(subject, authorize)).rejects.toThrow("not eligible");
});

it("requires a new preview after a policy change and rejects marketplace orders", async () => {
  const subject = await setupOrder();
  const preview = await previewOrderContactRetention(subject, authorize);
  const policy = await op("tancommerceSaveOrderRetentionSettings", {
    token: staff,
    method: "POST",
    input: {
      expectedVersion: "1",
      policy: { ...defaultOrderRetentionPolicy, fulfilled: { amount: 2, unit: "days" } },
    },
  });
  expect(policy.status).toBe(200);
  await expect(
    redactOrderContactForRetention({ ...subject, previewToken: preview.previewToken }, authorize),
  ).rejects.toThrow("changed");
  const attempt = await getAs(context, { collection: "checkout_attempt", id: subject.orderId });
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    "checkout_attempt",
    subject.orderId,
    {
      ...attempt.doc,
      marketplaceEnabled: true,
    },
    {
      ctx: context,
      expectedRevision: Number(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await expect(previewOrderContactRetention(subject, authorize)).rejects.toThrow("unsupported");
});

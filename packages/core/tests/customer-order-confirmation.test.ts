import { randomUUID } from "node:crypto";
import { commitDocument, getAs, getStorage, runEventDispatch } from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  confirm,
  confirmShopper,
  context,
  getQuoteVersion,
  owner,
  op,
  staff,
  setAdjustments,
  setItem,
} from "./checkout-fixture.ts";

afterEach(() => {
  setMailAdapter(null);
});

async function createOrder(input: { paymentStatus: "paid" | "unpaid"; email?: string }) {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, {
    collection: checkoutAttemptCollection.name,
    id: checkout.id,
  });
  if (!attempt) {
    throw new Error("The checkout attempt is missing.");
  }
  const quote = z
    .object({
      currency: z.string(),
      payableAmount: z.int().nonnegative(),
      items: z.array(z.unknown()),
    })
    .parse(attempt.doc.quote);
  const paymentStatus = input.paymentStatus === "paid" ? "paid" : "pending";
  await commitDocument(
    orderCollection.name,
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: `TC-${checkout.id}`,
      ...(input.email ? { customerEmail: input.email } : null),
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      status: input.paymentStatus === "paid" ? "processing" : "on-hold",
      paymentStatus: input.paymentStatus,
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await commitDocument(
    checkoutAttemptCollection.name,
    checkout.id,
    { ...attempt.doc, paymentStatus, reservationState: "consumed" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  return checkout.id;
}

it("sends a customer confirmation after payment and ignores pending or refunded orders", async () => {
  const sent: Array<MailMessage> = [];
  const calls: Array<MailMessage> = [];
  const accepted = new Set<string>();
  setMailAdapter({
    async send(message) {
      calls.push(message);
      const key = message.idempotencyKey ?? "missing-key";
      if (!accepted.has(key)) {
        accepted.add(key);
        sent.push(message);
      }
      return { id: `mail-${sent.length}` };
    },
  });

  const orderId = await createOrder({ paymentStatus: "unpaid", email: "shopper@example.test" });
  await runEventDispatch();
  expect(sent).toHaveLength(0);

  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, orderId);
  if (!order || !attempt) {
    throw new Error("The checkout records are missing.");
  }
  await commitDocument(
    orderCollection.name,
    orderId,
    { ...order.doc, status: "processing", paymentStatus: "paid" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await commitDocument(
    checkoutAttemptCollection.name,
    orderId,
    { ...attempt.doc, paymentStatus: "paid" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();

  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "shopper@example.test",
    subject: `Order confirmation for TC-${orderId}`,
    text: expect.stringContaining("We received payment"),
    idempotencyKey: expect.stringMatching(/^tancommerce-order-confirmation-/),
  });
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc.paymentStatus).toBe(
    "paid",
  );

  const paidOrder = await storage.getDocument(orderCollection.name, orderId);
  if (!paidOrder) {
    throw new Error("The paid order is missing.");
  }
  await commitDocument(
    orderCollection.name,
    orderId,
    { ...paidOrder.doc, status: "fulfilled" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(paidOrder.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(calls).toHaveLength(2);
  expect(calls[1]?.idempotencyKey).toMatch(/^tancommerce-order-completed-/);
  expect(sent).toHaveLength(2);

  const fulfilledOrder = await storage.getDocument(orderCollection.name, orderId);
  if (!fulfilledOrder) {
    throw new Error("The fulfilled order is missing.");
  }
  await commitDocument(
    orderCollection.name,
    orderId,
    { ...fulfilledOrder.doc, status: "refunded", paymentStatus: "refunded" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(fulfilledOrder.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(sent).toHaveLength(2);
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc.paymentStatus).toBe(
    "refunded",
  );
});

it("notifies the shopper when authorized staff completes a paid order", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return { id: `mail-${sent.length}` };
    },
  });

  const orderId = await createOrder({ paymentStatus: "paid", email: "shopper@example.test" });
  await runEventDispatch();
  expect(sent.filter((message) => message.subject.startsWith("Order confirmation"))).toHaveLength(
    1,
  );

  const completion = await op("tancommerceMarkAdminOrderFulfilled", {
    token: staff,
    method: "POST",
    input: { orderId },
  });
  expect(completion.status, await completion.clone().text()).toBe(200);
  await runEventDispatch();

  const completionMessage = sent.find((message) => message.subject.includes("complete"));
  expect(completionMessage).toMatchObject({
    to: "shopper@example.test",
    subject: `Your order TC-${orderId} is complete`,
    text: expect.stringContaining(`Order TC-${orderId} has been completed`),
    idempotencyKey: expect.stringMatching(/^tancommerce-order-completed-/),
  });

  const storage = await getStorage();
  const completedOrder = await storage.getDocument(orderCollection.name, orderId);
  expect(completedOrder?.doc).toMatchObject({
    status: "fulfilled",
    paymentStatus: "paid",
    amount: expect.any(Number),
  });
  expect(await runEventDispatch()).toMatchObject({ delivered: 0, retried: 0 });
  expect(sent.filter((message) => message.subject.includes("complete"))).toHaveLength(1);
});

it("does not resend a receipt when a fulfillment update also changes the saved email", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  const orderId = await createOrder({ paymentStatus: "paid", email: "original@example.test" });
  await runEventDispatch();
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  if (!order) {
    throw new Error("The order is missing.");
  }
  await commitDocument(
    orderCollection.name,
    orderId,
    { ...order.doc, status: "fulfilled", customerEmail: "updated@example.test" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();

  expect(sent.filter((message) => message.subject.startsWith("Order confirmation"))).toHaveLength(
    1,
  );
  const completionMessages = sent.filter((message) => message.subject.includes("is complete"));
  expect(completionMessages).toHaveLength(1);
  expect(completionMessages[0]).toMatchObject({ to: "updated@example.test" });
});

it("retries a failed completion email with a stable key and preserves payment state", async () => {
  const keys: Array<string | undefined> = [];
  const accepted = new Set<string>();
  let completedDeliveries = 0;
  setMailAdapter({
    async send(message) {
      if (message.subject.includes("is complete")) {
        const key = message.idempotencyKey ?? "missing-key";
        keys.push(message.idempotencyKey);
        completedDeliveries += 1;
        if (!accepted.has(key)) {
          accepted.add(key);
          throw new Error("provider accepted the message but the response was lost");
        }
      }
      return {};
    },
  });

  const orderId = await createOrder({ paymentStatus: "paid", email: "retry@example.test" });
  await runEventDispatch();
  const completion = await op("tancommerceMarkAdminOrderFulfilled", {
    token: staff,
    method: "POST",
    input: { orderId },
  });
  expect(completion.status, await completion.clone().text()).toBe(200);

  expect((await runEventDispatch()).retried).toBe(1);
  await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() });

  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(accepted.size).toBe(1);
  expect(completedDeliveries).toBe(2);
  const storage = await getStorage();
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc).toMatchObject({
    status: "fulfilled",
    paymentStatus: "paid",
  });
  expect(
    (await storage.getDocument(checkoutAttemptCollection.name, orderId))?.doc.paymentStatus,
  ).toBe("paid");
});

it("does not send a completion email for marketplace orders", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  const orderId = await createOrder({
    paymentStatus: "paid",
    email: "seller-shopper@example.test",
  });
  await runEventDispatch();
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, orderId);
  if (!order || !attempt) {
    throw new Error("The checkout records are missing.");
  }
  await commitDocument(
    checkoutAttemptCollection.name,
    orderId,
    { ...attempt.doc, marketplaceEnabled: true },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await commitDocument(
    orderCollection.name,
    orderId,
    { ...order.doc, status: "fulfilled" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();

  expect(sent.filter((message) => message.subject.includes("is complete"))).toHaveLength(0);
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc.paymentStatus).toBe(
    "paid",
  );
});

it("does not announce completion when payment evidence is unpaid or mismatched", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  const unpaidOrderId = await createOrder({
    paymentStatus: "unpaid",
    email: "unpaid@example.test",
  });
  const mismatchedOrderId = await createOrder({
    paymentStatus: "paid",
    email: "mismatched@example.test",
  });
  const storage = await getStorage();
  for (const [orderId, mismatch] of [
    [unpaidOrderId, false],
    [mismatchedOrderId, true],
  ] as const) {
    const savedOrder = await storage.getDocument(orderCollection.name, orderId);
    if (!savedOrder) {
      throw new Error("The order is missing.");
    }
    await commitDocument(
      orderCollection.name,
      orderId,
      {
        ...savedOrder.doc,
        ...(mismatch ? { amount: Number(savedOrder.doc.amount) + 1 } : null),
        status: "fulfilled",
      },
      {
        ctx: context,
        expectedRevision: z.int().positive().parse(savedOrder.doc._revision),
        expectedPendingVersion: 0,
      },
    );
  }
  await runEventDispatch();

  expect(sent.filter((message) => message.subject.includes("is complete"))).toHaveLength(0);
  expect((await storage.getDocument(orderCollection.name, unpaidOrderId))?.doc.paymentStatus).toBe(
    "unpaid",
  );
  expect(
    (await storage.getDocument(orderCollection.name, mismatchedOrderId))?.doc.paymentStatus,
  ).toBe("paid");
});

it("confirms a zero-total order without describing it as paid", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const response = await confirm(
    owner,
    await getQuoteVersion(owner),
    randomUUID(),
    "free-shopper@example.test",
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const checkout = z.object({ result: z.object({ id: z.string() }) }).parse(await response.json());

  await runEventDispatch();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "free-shopper@example.test",
    text: expect.stringContaining("No payment was due"),
    idempotencyKey: expect.any(String),
  });
  expect(sent[0]?.text).not.toContain("We received payment");
  expect(
    (await (await getStorage()).getDocument(orderCollection.name, checkout.result.id))?.doc,
  ).toMatchObject({ paymentStatus: "no_payment_required", amount: 0 });

  const completion = await op("tancommerceMarkAdminOrderFulfilled", {
    token: staff,
    method: "POST",
    input: { orderId: checkout.result.id },
  });
  expect(completion.status, await completion.clone().text()).toBe(200);
  await runEventDispatch();
  const completionMessage = sent.find((message) => message.subject.includes("is complete"));
  expect(completionMessage).toMatchObject({
    to: "free-shopper@example.test",
    subject: `Your order ${checkout.result.id} is complete`,
    idempotencyKey: expect.stringMatching(/^tancommerce-order-completed-/),
  });
});

it("retries failed delivery with one stable idempotency key without changing payment state", async () => {
  const orderId = await createOrder({ paymentStatus: "paid", email: "shopper@example.test" });
  const accepted = new Set<string>();
  const keys: Array<string | undefined> = [];
  let successfulSends = 0;
  setMailAdapter({
    async send(message) {
      const key = message.idempotencyKey ?? "missing-key";
      keys.push(message.idempotencyKey);
      if (!accepted.has(key)) {
        accepted.add(key);
        throw new Error("private provider response");
      }
      successfulSends += 1;
      return { id: "mail-retry" };
    },
  });

  expect((await runEventDispatch()).retried).toBe(1);
  expect(
    (await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() })).delivered,
  ).toBeGreaterThan(0);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(accepted.size).toBe(1);
  expect(successfulSends).toBe(1);
  const storage = await getStorage();
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc.paymentStatus).toBe(
    "paid",
  );
  expect(
    (await storage.getDocument(checkoutAttemptCollection.name, orderId))?.doc.paymentStatus,
  ).toBe("paid");
});

it("does not deliver without a saved email or matching payment evidence", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  await createOrder({ paymentStatus: "paid" });
  const mismatchedOrderId = await createOrder({
    paymentStatus: "unpaid",
    email: "other-shopper@example.test",
  });
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, mismatchedOrderId);
  if (!order) {
    throw new Error("The unpaid order is missing.");
  }
  await commitDocument(
    orderCollection.name,
    mismatchedOrderId,
    { ...order.doc, paymentStatus: "paid", status: "processing" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await runEventDispatch();
  expect(sent).toHaveLength(0);
  expect(
    (await storage.getDocument(orderCollection.name, mismatchedOrderId))?.doc.paymentStatus,
  ).toBe("paid");
});

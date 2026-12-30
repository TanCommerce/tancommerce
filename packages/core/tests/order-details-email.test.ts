import { createHash, randomUUID } from "node:crypto";
import { commitDocument, getStorage, runEventDispatch } from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  deliverRequestedOrderDetailsEmail,
  queueAuthorizedOrderDetailsEmail,
} from "../src/order-details-email.ts";
import { confirmShopper, context, op, owner, setItem, staff, viewer } from "./checkout-fixture.ts";

afterEach(() => setMailAdapter(null));

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const bulk = (token: string, requests: Array<{ orderId: string; requestId: string }>) =>
  op("tancommerceBulkSendAdminOrderDetails", {
    token,
    method: "POST",
    input: { requests, confirmSend: true },
  });

it("queues one authorized order-details email per request and rechecks the recipient", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, checkout.id);
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, checkout.id);
  if (!attempt) {
    throw new Error("Missing checkout.");
  }
  const quote = z
    .object({ payableAmount: z.int(), currency: z.string(), items: z.array(z.unknown()) })
    .parse(attempt.doc.quote);
  await commitDocument(
    orderCollection.name,
    checkout.id,
    {
      ...order?.doc,
      checkoutAttemptId: checkout.id,
      orderNumber: `TC-${checkout.id}`,
      customerEmail: "shopper@example.test",
      status: "processing",
      paymentStatus: "paid",
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      fulfillmentStatus: "ready",
      published: false,
    },
    {
      ctx: context,
      expectedRevision: order ? z.int().positive().parse(order.doc._revision) : 0,
      expectedPendingVersion: 0,
    },
  );
  await commitDocument(
    checkoutAttemptCollection.name,
    checkout.id,
    { ...attempt.doc, paymentStatus: "paid", reservationState: "consumed" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const requestId = randomUUID();
  const input = { orderId: checkout.id, requestId, confirmSend: true };
  const call = (token: string, value = input) =>
    op("tancommerceSendAdminOrderDetails", { token, method: "POST", input: value });
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  expect((await call(viewer)).status).toBe(403);
  expect((await call(staff, { ...input, confirmSend: false })).status).toBe(400);
  const queued = await call(staff);
  expect(queued.status, await queued.clone().text()).toBe(200);
  expect(await queued.json()).toMatchObject({ result: { status: "queued" } });
  expect(await (await call(staff)).json()).toMatchObject({ result: { status: "already_queued" } });
  const requests = [
    { orderId: checkout.id, requestId },
    { orderId: `checkout-${"b".repeat(64)}`, requestId: randomUUID() },
  ];
  expect((await bulk(viewer, requests)).status).toBe(403);
  expect((await bulk(staff, [requests[0], requests[0]])).status).toBe(400);
  const bulkResult = await bulk(staff, requests);
  expect(bulkResult.status, await bulkResult.clone().text()).toBe(200);
  expect(await bulkResult.json()).toMatchObject({
    result: {
      results: [
        { ...requests[0], status: "already_queued" },
        { ...requests[1], status: "not_found" },
      ],
    },
  });
  await runEventDispatch();
  const copies = sent.filter((message) =>
    message.idempotencyKey?.startsWith("tancommerce-order-details-"),
  );
  expect(copies).toHaveLength(1);
  expect(copies[0]).toMatchObject({
    to: "shopper@example.test",
    text: expect.stringContaining("Order total:"),
  });
  const noteId = hash(
    JSON.stringify(["order-details-email", "tancommerce", checkout.id, "staff", requestId]),
  );
  await expect(
    deliverRequestedOrderDetailsEmail(
      {
        noteId,
        storeId: "tancommerce",
        recipientHash: hash("different@example.test"),
      },
      "tancommerce",
    ),
  ).rejects.toThrow("recipient changed");
  await expect(
    queueAuthorizedOrderDetailsEmail({
      storeId: "tancommerce",
      orderId: checkout.id,
      authorId: "staff",
      requestId: randomUUID(),
      authorize: () => false,
    }),
  ).rejects.toThrow("Order not found");
});

import { commitDocument, verifyWebhookSignature } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { context } from "./checkout-fixture.ts";
import { deliverOrderWebhook, orderWebhookEventHandlers } from "../src/order-webhooks.ts";
import type { OrderWebhookOptions } from "../src/order-webhooks.ts";

const event = { id: "event-1", documentId: "order-1", occurredAt: "2026-12-26T12:00:00.000Z" };
const secret = "a".repeat(32);

async function seedOrder(published = false) {
  await commitDocument(
    "order",
    event.documentId,
    {
      orderNumber: event.documentId,
      currency: "USD",
      checkoutAttemptId: event.documentId,
      customerEmail: "private@example.test",
      published,
    },
    { ctx: context },
  );
}

function fixture() {
  const resolveSubscriptions = vi.fn(async () => [
    { id: "sub-1", url: "https://merchant.example.test/hooks", secret },
  ]);
  const send = vi.fn(async (_input: Parameters<OrderWebhookOptions["send"]>[0]) => ({
    status: 204,
  }));
  const recordAttempt = vi.fn(
    async (_input: Parameters<OrderWebhookOptions["recordAttempt"]>[0]) => {},
  );
  const options = { resolveSubscriptions, send, recordAttempt } satisfies OrderWebhookOptions;
  return { options, resolveSubscriptions, send, recordAttempt };
}

it("signs minimal events and keeps delivery identity stable on retry", async () => {
  await seedOrder();
  const { options, resolveSubscriptions, send, recordAttempt } = fixture();
  await deliverOrderWebhook("store-1", "order.created", event, options);
  await deliverOrderWebhook("store-1", "order.created", event, options);
  expect(resolveSubscriptions).toHaveBeenCalledWith({
    storeId: "store-1",
    orderId: "order-1",
    topic: "order.created",
  });
  const first = send.mock.calls[0]?.[0];
  const second = send.mock.calls[1]?.[0];
  expect(first?.deliveryId).toBe(second?.deliveryId);
  expect(JSON.parse(first.body)).toEqual({
    id: event.id,
    topic: "order.created",
    occurredAt: event.occurredAt,
    orderId: event.documentId,
  });
  expect(
    await verifyWebhookSignature({
      secret,
      body: first.body,
      timestamp: first.headers["x-tancommerce-webhook-timestamp"] ?? null,
      signature: first.headers["x-tancommerce-webhook-signature"] ?? null,
    }),
  ).toBe(true);
  expect(first?.body).not.toContain("private@example.test");
  expect(recordAttempt).toHaveBeenCalledWith(
    expect.objectContaining({ storeId: "store-1", outcome: "delivered", status: 204 }),
  );
  expect(orderWebhookEventHandlers("store-1", options)).toHaveLength(2);
});

it("does not deliver absent, published or malformed orders", async () => {
  const { options, send, resolveSubscriptions } = fixture();
  await deliverOrderWebhook("store-1", "order.created", event, options);
  await expect(seedOrder(true)).rejects.toThrow("Orders must remain unpublished.");
  await seedOrder();
  await deliverOrderWebhook(
    "store-1",
    "order.created",
    { ...event, occurredAt: "invalid" },
    options,
  );
  expect(send).not.toHaveBeenCalled();
  expect(resolveSubscriptions).not.toHaveBeenCalled();
});

it.each([
  "http://merchant.example.test/hook",
  "https://127.0.0.1/hook",
  "https://localhost/hook",
  "https://internal.local/hook",
  "https://user:pass@merchant.example.test/hook",
  "https://merchant.example.test:8443/hook",
])("rejects unsafe destination %s before sending", async (url) => {
  await seedOrder();
  const { options, send } = fixture();
  options.resolveSubscriptions.mockResolvedValue([{ id: "sub-1", url, secret }]);
  await expect(deliverOrderWebhook("store-1", "order.updated", event, options)).rejects.toThrow(
    "subscriptions are unavailable",
  );
  expect(send).not.toHaveBeenCalled();
});

it("records failures without exposing transport secrets and retries with the same identity", async () => {
  await seedOrder();
  const { options, send, recordAttempt } = fixture();
  send.mockRejectedValueOnce(new Error("private transport credential"));
  await expect(deliverOrderWebhook("store-1", "order.updated", event, options)).rejects.toThrow(
    "Order webhook delivery failed.",
  );
  expect(recordAttempt).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  await deliverOrderWebhook("store-1", "order.updated", event, options);
  expect(send.mock.calls[0]?.[0].deliveryId).toBe(send.mock.calls[1]?.[0].deliveryId);
  send.mockResolvedValueOnce({ status: 503 });
  await expect(deliverOrderWebhook("store-1", "order.updated", event, options)).rejects.toThrow(
    "Order webhook delivery failed.",
  );
  expect(recordAttempt).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: "failed", status: 503 }),
  );
});

it("fails closed on duplicate subscriptions or audit failures", async () => {
  await seedOrder();
  const { options, send, recordAttempt } = fixture();
  options.resolveSubscriptions.mockResolvedValue([
    { id: "sub-1", url: "https://merchant.example.test/hooks", secret },
    { id: "sub-1", url: "https://merchant.example.test/other", secret },
  ]);
  await expect(deliverOrderWebhook("store-1", "order.created", event, options)).rejects.toThrow(
    "subscriptions are unavailable",
  );
  expect(send).not.toHaveBeenCalled();
  options.resolveSubscriptions.mockResolvedValue([
    { id: "sub-1", url: "https://merchant.example.test/hooks", secret },
  ]);
  recordAttempt.mockRejectedValueOnce(new Error("private audit error"));
  await expect(deliverOrderWebhook("store-1", "order.created", event, options)).rejects.toThrow(
    "attempt could not be recorded",
  );
});

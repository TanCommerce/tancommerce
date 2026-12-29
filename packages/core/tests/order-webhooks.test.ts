import { commitDocument, verifyWebhookSignature } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { context } from "./checkout-fixture.ts";
import { deliverOrderWebhook, orderWebhookEventHandlers } from "../src/order-webhooks.ts";
import type { OrderWebhookOptions } from "../src/order-webhooks.ts";
import {
  claimOrderDelivery,
  finishOrderDelivery,
  orderDeliveryId,
} from "../src/order-webhook-delivery.ts";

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
  expect(send).toHaveBeenCalledTimes(1);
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
    "Order webhook delivery or attempt recording failed.",
  );
  expect(recordAttempt).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  send.mockResolvedValueOnce({ status: 503 });
  await expect(deliverOrderWebhook("store-1", "order.updated", event, options)).rejects.toThrow(
    "Order webhook delivery or attempt recording failed.",
  );
  expect(recordAttempt).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: "failed", status: 503 }),
  );
  await deliverOrderWebhook("store-1", "order.updated", event, options);
  expect(send.mock.calls.map(([input]) => input.deliveryId)).toEqual(
    Array(3).fill(send.mock.calls[0]?.[0].deliveryId),
  );
  expect(recordAttempt.mock.calls.map(([input]) => input.attempt)).toEqual([1, 2, 3]);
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
    "Order webhook delivery or attempt recording failed.",
  );
  await deliverOrderWebhook("store-1", "order.created", event, options);
  expect(send).toHaveBeenCalledTimes(1);
  expect(recordAttempt.mock.calls.map(([input]) => input.attempt)).toEqual([1, 1]);
});

it("continues to other receivers and retries only the failed delivery", async () => {
  await seedOrder();
  const { options, send, recordAttempt } = fixture();
  options.resolveSubscriptions.mockResolvedValue([
    { id: "sub-1", url: "https://merchant.example.test/hooks", secret },
    { id: "sub-2", url: "https://other.example.test/hooks", secret },
  ]);
  send.mockResolvedValueOnce({ status: 503 });
  await expect(deliverOrderWebhook("store-1", "order.created", event, options)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
  await deliverOrderWebhook("store-1", "order.created", event, options);
  expect(send.mock.calls.map(([input]) => input.url)).toEqual([
    "https://merchant.example.test/hooks",
    "https://other.example.test/hooks",
    "https://merchant.example.test/hooks",
  ]);
  expect(recordAttempt.mock.calls.map(([input]) => [input.subscriptionId, input.attempt])).toEqual([
    ["sub-1", 1],
    ["sub-2", 1],
    ["sub-1", 2],
  ]);
});

it("prevents concurrent workers from sending the same claimed delivery", async () => {
  await seedOrder();
  const { options, send } = fixture();
  let started!: () => void;
  let release!: (value: { status: number }) => void;
  const sending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const response = new Promise<{ status: number }>((resolve) => {
    release = resolve;
  });
  send.mockImplementationOnce(() => {
    started();
    return response;
  });
  const first = deliverOrderWebhook("store-1", "order.created", event, options);
  await sending;
  await expect(deliverOrderWebhook("store-1", "order.created", event, options)).rejects.toThrow();
  release({ status: 204 });
  await first;
  await deliverOrderWebhook("store-1", "order.created", event, options);
  expect(send).toHaveBeenCalledTimes(1);
});

it("reclaims expired sends and rejects a stale worker's result", async () => {
  const identity = {
    storeId: "store-1",
    eventId: event.id,
    orderId: event.documentId,
    occurredAt: event.occurredAt,
    subscriptionId: "sub-1",
    topic: "order.created" as const,
  };
  const deliveryId = orderDeliveryId(identity.storeId, identity.eventId, identity.subscriptionId);
  const first = await claimOrderDelivery(deliveryId, identity);
  expect(first.kind).toBe("send");
  if (first.kind !== "send") {
    throw new Error("Expected a claim.");
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
  try {
    const second = await claimOrderDelivery(deliveryId, identity);
    expect(second.kind).toBe("send");
    if (second.kind !== "send") {
      throw new Error("Expected a replacement claim.");
    }
    expect(second.checkpoint.attempt).toBe(2);
    await expect(
      finishOrderDelivery(deliveryId, identity, first.checkpoint, 204),
    ).rejects.toThrow();
    await finishOrderDelivery(deliveryId, identity, second.checkpoint, 204);
  } finally {
    clock.mockRestore();
  }
});

it("keeps delivery checkpoints isolated by store and rejects changed identities", async () => {
  await seedOrder();
  const { options, send } = fixture();
  await deliverOrderWebhook("store-1", "order.created", event, options);
  await deliverOrderWebhook("store-2", "order.created", event, options);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0].deliveryId).not.toBe(send.mock.calls[1]?.[0].deliveryId);
  await expect(deliverOrderWebhook("store-1", "order.updated", event, options)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});

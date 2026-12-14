import { afterEach, expect, it, vi } from "vite-plus/test";
import Stripe from "stripe";
import { handleStripeCheckoutWebhook } from "../src/index.ts";

afterEach(() => vi.unstubAllEnvs());

it("rejects an oversized Stripe webhook even without a Content-Length header", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": "invalid" },
    body: new Uint8Array(1024 * 1024 + 1),
  });
  expect(request.headers.has("content-length")).toBe(false);
  expect((await handleStripeCheckoutWebhook(request)).status).toBe(413);
});

it("does not trust a smaller declared Content-Length when streaming a webhook", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(700_000));
      controller.enqueue(new Uint8Array(400_000));
    },
    cancel,
  });
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": "invalid", "content-length": "1" },
    body: stream,
    duplex: "half",
  });
  expect((await handleStripeCheckoutWebhook(request)).status).toBe(413);
  expect(cancel).toHaveBeenCalledOnce();
});

it("verifies the original bytes of a signed webhook at the size limit", async () => {
  const secret = "whsec_test";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  const prefix = '{"id":"evt_boundary","type":"ignored.event","data":{"object":{"text":"';
  const suffix = '"}}}';
  const body = prefix + "a".repeat(1024 * 1024 - prefix.length - suffix.length) + suffix;
  const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": signature },
    body,
  });
  expect((await handleStripeCheckoutWebhook(request)).status).toBe(204);
});

it("rejects a request whose body has already been locked by middleware", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": "invalid" },
    body: "payload",
  });
  const reader = request.body?.getReader();
  try {
    expect((await handleStripeCheckoutWebhook(request)).status).toBe(400);
  } finally {
    reader?.releaseLock();
  }
});

it("returns a retryable response without reading a throttled webhook", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": "invalid" },
    body: "payload",
  });
  const response = await handleStripeCheckoutWebhook(request, {
    admit: () => ({ allowed: false, retryAfterSeconds: 30 }),
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("30");
  expect(request.bodyUsed).toBe(false);
});

it("accepts a valid signed delivery when retried after throttling", async () => {
  const secret = "whsec_test";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  const body = '{"id":"evt_retry","type":"ignored.event","data":{"object":{}}}';
  const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const delivery = () =>
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "stripe-signature": signature },
      body,
    });
  expect(
    (await handleStripeCheckoutWebhook(delivery(), { admit: () => ({ allowed: false }) })).status,
  ).toBe(503);
  expect(
    (await handleStripeCheckoutWebhook(delivery(), { admit: () => ({ allowed: true }) })).status,
  ).toBe(204);
});

it("fails retryably if the host admission control is unavailable", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "stripe-signature": "signature" },
    body: "payload",
  });
  const response = await handleStripeCheckoutWebhook(request, {
    admit: () => {
      throw new Error("limiter unavailable");
    },
  });
  expect(response.status).toBe(503);
  expect(request.bodyUsed).toBe(false);
});

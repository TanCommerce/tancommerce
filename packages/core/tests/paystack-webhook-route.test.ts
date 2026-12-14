import { createHmac } from "node:crypto";
import { getAs, listAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  createPaystackHostedClient,
  createPaystackPaymentProvider,
} from "../../paystack/src/index.ts";
import { handleProviderPaymentWebhook, recoverProviderPaymentEvents } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { confirmShopper, context, owner, setItem } from "./checkout-fixture.ts";

async function fixture() {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  const secret = "whsec_fixture";
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: vi.fn(async (input: string | Request | URL) => {
      const url = new URL(
        typeof input === "string" ? input : "url" in input ? input.url : input.href,
      );
      return url.pathname.endsWith("/initialize")
        ? Response.json({
            status: true,
            data: {
              reference: `tc-${attempt.id}`,
              authorization_url: "https://checkout.paystack.com/session",
              access_code: "session",
            },
          })
        : Response.json({
            status: true,
            data: {
              id: 123,
              status: "success",
              reference: `tc-${attempt.id}`,
              amount: 2300,
              currency: "USD",
              domain: "test",
            },
          });
    }),
  });
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    ...createPaystackPaymentProvider(scope, { scheme: "current" }),
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: client.initialize,
  });
  const checkout = {
    registry,
    scope,
    providerId: "paystack",
    requirements: { style: "hosted" as const, currency: "USD", paymentMethods: [], features: [] },
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
  };
  const webhook = {
    registry,
    scope,
    providerId: "paystack",
    signatureHeaderName: "paystack-signature",
    secret,
    eventTypes: ["charge.success"],
    verify: client.verify,
    retryAfterMs: 0,
  };
  const body = JSON.stringify({
    event: "charge.success",
    data: { reference: `tc-${attempt.id}`, status: "success" },
  });
  const time = Math.floor(Date.now() / 1000);
  const signature = `t=${time},v1=whk_fixture:${createHmac("sha512", secret).update(`${time}.${body}`).digest("hex")}`;
  const request = (rawBody = body, signed = signature) =>
    new Request("https://shop.example/webhooks/paystack", {
      method: "POST",
      headers: { "paystack-signature": signed },
      body: rawBody,
    });
  return { attempt, checkout, webhook, request };
}

it("records and retries an early delivery, then acknowledges verified settlement and replay", async () => {
  const { attempt, checkout, webhook, request } = await fixture();
  expect((await handleProviderPaymentWebhook(request(), webhook)).status).toBe(503);
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(1);
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    checkout,
    "buyer@example.com",
  );
  expect((await handleProviderPaymentWebhook(request(), webhook)).status).toBe(200);
  expect((await handleProviderPaymentWebhook(request(), webhook)).status).toBe(200);
  expect((await getAs(context, { collection: "order", id: attempt.id }))?.doc.paymentStatus).toBe(
    "paid",
  );
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("rejects tampering and oversized deliveries, and returns retryable throttling", async () => {
  const { webhook, request } = await fixture();
  expect((await handleProviderPaymentWebhook(request("tampered"), webhook)).status).toBe(401);
  expect(
    (await handleProviderPaymentWebhook(request("x".repeat(1024 * 1024 + 1)), webhook)).status,
  ).toBe(413);
  expect(
    (
      await handleProviderPaymentWebhook(request(), {
        ...webhook,
        admit: () => ({ allowed: false, retryAfterSeconds: 20 }),
      })
    ).status,
  ).toBe(503);
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(0);
}, 20_000);

it("recovers a recorded delivery without requiring a second webhook", async () => {
  const { attempt, checkout, webhook, request } = await fixture();
  expect((await handleProviderPaymentWebhook(request(), webhook)).status).toBe(503);
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    checkout,
    "buyer@example.com",
  );
  const result = await recoverProviderPaymentEvents(webhook);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.status).toBe("processed");
  expect((await getAs(context, { collection: "order", id: attempt.id }))?.doc.paymentStatus).toBe(
    "paid",
  );
  expect((await recoverProviderPaymentEvents(webhook)).items).toHaveLength(0);
}, 20_000);

it("keeps unavailable verification retryable and rejects other methods", async () => {
  const { attempt, checkout, webhook, request } = await fixture();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    checkout,
    "buyer@example.com",
  );
  const unavailable = {
    ...webhook,
    verify: async () => {
      throw new Error("provider unavailable");
    },
  };
  expect((await handleProviderPaymentWebhook(request(), unavailable)).status).toBe(503);
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
  const wrongMethod = new Request("https://shop.example/webhooks/paystack");
  const response = await handleProviderPaymentWebhook(wrongMethod, webhook);
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("POST");
}, 20_000);

it("keeps unsupported signed events for review without settling", async () => {
  const { attempt, checkout, webhook, request } = await fixture();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    checkout,
    "buyer@example.com",
  );
  expect(
    (await handleProviderPaymentWebhook(request(), { ...webhook, eventTypes: ["other"] })).status,
  ).toBe(503);
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
  const recovered = await recoverProviderPaymentEvents(webhook);
  expect(recovered.items[0]?.status).toBe("needs_review");
}, 20_000);

import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearPaymentProviders,
  getPaymentProvider,
  listPaymentProviders,
  mockPaymentProvider,
  registerPaymentProvider,
  requirePaymentProvider,
  stripePaymentProvider,
} from "../src/payment-provider/index.ts";

describe("payment-provider registry", () => {
  beforeEach(() => {
    clearPaymentProviders();
    registerPaymentProvider(stripePaymentProvider);
  });

  it("registers Stripe by default from the payment-provider entry", () => {
    expect(getPaymentProvider("stripe")?.label).toBe("Stripe");
  });

  it("registers additional providers", () => {
    registerPaymentProvider(mockPaymentProvider);
    expect(
      listPaymentProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(["mock", "stripe"]);
  });

  it("requirePaymentProvider throws for missing ids", () => {
    expect(() => requirePaymentProvider("paystack")).toThrow(/not registered/);
  });

  it("mock provider declines tok_decline", async () => {
    registerPaymentProvider(mockPaymentProvider);
    const result = await mockPaymentProvider.charge?.({
      customerEmail: "a@b.co",
      amount: { currency: "USD", amount: 100 },
      paymentToken: "tok_decline",
    });
    expect(result?.status).toBe("declined");
  });
});

describe("hosted Stripe Checkout", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the accepted minor-unit amount and the stable Session key on every call", async () => {
    const send = vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      const form = new URLSearchParams(await request.text());
      expect(request.url).toBe("https://api.stripe.com/v1/checkout/sessions");
      expect(request.headers.get("idempotency-key")).toBe("checkout-fixture");
      expect(form.get("line_items[0][price_data][unit_amount]")).toBe("12003");
      expect(form.get("line_items[0][price_data][currency]")).toBe("ngn");
      return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    vi.stubGlobal("fetch", send);
    const input = {
      amount: { amount: 12_003, currency: "NGN" },
      orderDraftId: "fixture",
      customerEmail: "shopper@example.test",
      idempotencyKey: "checkout-fixture",
      expiresAt: Math.floor(Date.now() / 1000) + 45 * 60,
      successUrl: "https://store.example.test/checkout/result",
      cancelUrl: "https://store.example.test/checkout/result",
    };
    const first = await stripePaymentProvider.initHostedCheckout?.(input);
    expect(first?.sessionId).toBe("cs_test_1");
    expect(await stripePaymentProvider.initHostedCheckout?.(input)).toEqual(first);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("verifies the original bytes and refuses the same JSON with different whitespace", async () => {
    const secret = "whsec_fixture";
    const body =
      '{ "id": "evt_raw", "type": "checkout.session.completed", "data": { "object": {} } }';
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
    const encoder = new TextEncoder();
    expect(
      await stripePaymentProvider.verifyWebhook({
        rawBody: encoder.encode(body),
        signatureHeader: signature,
        secret,
      }),
    ).toMatchObject({
      id: "evt_raw",
      type: "checkout.session.completed",
    });
    expect(
      await stripePaymentProvider.verifyWebhook({
        rawBody: encoder.encode(body.replaceAll(" ", "")),
        signatureHeader: signature,
        secret,
      }),
    ).toBeNull();
  });
});

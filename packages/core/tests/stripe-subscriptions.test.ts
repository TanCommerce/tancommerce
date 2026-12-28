import Stripe from "stripe";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setMailAdapter } from "../src/mail.ts";
import {
  handleStripeSubscriptionWebhook,
  startStripeSubscription,
} from "../src/stripe-subscriptions.ts";

const secret = "whsec_subscription_fixture";
const requestId = "0ef9274b-55d8-4c3b-809e-13faf7417041";

function webhook(type: string, id = "in_123", signed = true) {
  const payload = JSON.stringify({
    id: "evt_123",
    type,
    livemode: false,
    data: { object: { object: type.startsWith("invoice.") ? "invoice" : "subscription", id } },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  return new Request("https://store.example.test/stripe/billing", {
    method: "POST",
    headers: { "stripe-signature": signed ? signature : "invalid" },
    body: payload,
  });
}

afterEach(() => setMailAdapter(null));

it("opens hosted subscription Checkout with a trusted recurring price and retry key", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      Response.json({ id: "cs_test_123", url: "https://checkout.stripe.com/c/pay/test" }),
    );
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  await expect(
    startStripeSubscription(stripe, {
      priceId: "price_123",
      customerId: "cus_123",
      successUrl: "https://shop.example.test/success",
      cancelUrl: "https://shop.example.test/cart",
      requestId,
    }),
  ).resolves.toMatchObject({ id: "cs_test_123" });
  const request = fetch.mock.calls[0]?.[1];
  const form = new URLSearchParams(String(request?.body));
  expect(form.get("mode")).toBe("subscription");
  expect(form.has("subscription_data[trial_period_days]")).toBe(false);
  expect(form.get("customer")).toBe("cus_123");
  expect(form.get("line_items[0][price]")).toBe("price_123");
  expect(new Headers(request?.headers).get("idempotency-key")).toBe(
    `tancommerce-subscription-${requestId}`,
  );
});

it("retries failed dunning delivery with one key and suppresses stale failures after payment", async () => {
  const invoice = {
    id: "in_123",
    livemode: false,
    customer: "cus_123",
    status: "open",
    hosted_invoice_url: "https://invoice.stripe.com/i/test",
    parent: { subscription_details: { subscription: "sub_123" } },
  };
  const subscription = {
    id: "sub_123",
    livemode: false,
    customer: "cus_123",
    status: "past_due",
  };
  const retrieveInvoice = vi.fn(() => Response.json(invoice));
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
    String(input).includes("/invoices/") ? retrieveInvoice() : Response.json(subscription),
  );
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  const reconcile = vi.fn(async () => ({ email: "shopper@example.test" }));
  const options = { stripe, webhookSecret: secret, livemode: false, reconcile };
  const send = vi.fn().mockRejectedValueOnce(new Error("temporary")).mockResolvedValue({});
  setMailAdapter({ send });

  expect(
    (
      await handleStripeSubscriptionWebhook(
        webhook("invoice.payment_failed", "in_123", false),
        options,
      )
    ).status,
  ).toBe(400);
  expect(retrieveInvoice).not.toHaveBeenCalled();
  expect(
    (await handleStripeSubscriptionWebhook(webhook("invoice.payment_failed"), options)).status,
  ).toBe(503);
  expect(
    (await handleStripeSubscriptionWebhook(webhook("invoice.payment_failed"), options)).status,
  ).toBe(204);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    to: "shopper@example.test",
    idempotencyKey: "tancommerce-subscription-dunning-in_123",
  });

  retrieveInvoice.mockImplementation(() => Response.json({ ...invoice, status: "paid" }));
  expect((await handleStripeSubscriptionWebhook(webhook("invoice.paid"), options)).status).toBe(
    204,
  );
  expect(
    (await handleStripeSubscriptionWebhook(webhook("invoice.payment_failed"), options)).status,
  ).toBe(204);
  expect(reconcile).toHaveBeenLastCalledWith(
    subscription,
    expect.objectContaining({ status: "paid" }),
  );
  expect(
    (
      await handleStripeSubscriptionWebhook(
        webhook("customer.subscription.pending_update_applied", "sub_123"),
        options,
      )
    ).status,
  ).toBe(204);
  expect(reconcile).toHaveBeenLastCalledWith(expect.objectContaining(subscription));
  expect(send).toHaveBeenCalledTimes(2);
});

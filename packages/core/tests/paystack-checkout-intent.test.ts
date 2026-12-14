import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../../paystack/src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { confirmShopper, owner, setItem } from "./checkout-fixture.ts";

it("connects the durable initiation boundary to the Paystack adapter without retrying", async () => {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  const fetcher = vi.fn(async () =>
    Response.json({
      status: true,
      data: {
        reference: `tc-${attempt.id}`,
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "session",
      },
    }),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    id: "paystack",
    label: "Paystack",
    scope,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: client.initialize,
    async verifyWebhook() {
      return null;
    },
  });
  const options = {
    registry,
    scope,
    providerId: "paystack",
    requirements: { style: "hosted" as const, currency: "USD", paymentMethods: [], features: [] },
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
  };
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toEqual({
    status: "ready",
    checkoutId: attempt.id,
    url: "https://checkout.paystack.com/session",
  });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "ready" });
  expect(fetcher).toHaveBeenCalledOnce();
}, 20_000);

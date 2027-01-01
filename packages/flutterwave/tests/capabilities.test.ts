import { expect, it, vi } from "vite-plus/test";
import { createScopedPaymentProviderRegistry } from "tancommerce/payment-provider";
import {
  createFlutterwaveHostedProvider,
  createFlutterwaveMarketplaceTransferAdapter,
  flutterwavePaymentProvider,
} from "../src/index.ts";

function hostedOptions() {
  return {
    scope: { marketplace: "shop", account: "merchant", environment: "test" as const },
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    verifiedCurrencies: ["NGN"],
    verifiedPaymentMethods: ["card"],
    assertAccount: async () => true,
    assertPaymentOwnership: async () => true,
    prepareOrder: async () => ({
      customer: {
        address: {
          city: "Lagos",
          country: "NG",
          line1: "1 Test Road",
          postal_code: "100001",
          state: "Lagos",
        },
        name: { first: "Ada", last: "Lovelace" },
        phone: { country_code: "234", number: "8012345678" },
      },
      paymentMethod: { type: "card" },
    }),
    fetch: async () => new Response(null, { status: 503 }),
  };
}

it("keeps package registration disabled until a configured v4 provider is selected", async () => {
  expect(flutterwavePaymentProvider.capabilities).toMatchObject({
    hostedCheckout: false,
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
  });
  const charge = flutterwavePaymentProvider.charge;
  expect(charge).toBeDefined();
  if (!charge) {
    throw new Error("Default provider must reject unsupported on-page charges explicitly");
  }
  await expect(
    charge({
      customerEmail: "buyer@example.test",
      amount: { amount: 100, currency: "NGN" },
      paymentToken: "unused",
    }),
  ).rejects.toThrow("@tancommerce/flutterwave default provider does not support on-page charges");
});

it("opts into only configured v4 hosted redirect capabilities", () => {
  const hosted = createFlutterwaveHostedProvider(hostedOptions());
  expect(hosted.provider.capabilities).toEqual({
    hostedCheckout: true,
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
    sellerTransfers: false,
  });
  expect(hosted.provider.checkoutSupport).toEqual({
    currencies: ["NGN"],
    paymentMethods: ["card"],
    features: [],
  });
  const registry = createScopedPaymentProviderRegistry();
  const scope = hosted.provider.scope;
  registry.register(scope, hosted.provider);
  expect(() =>
    registry.requireCheckout(scope, "flutterwave", {
      style: "hosted",
      currency: "NGN",
      paymentMethods: ["card"],
      features: ["recurring"],
    }),
  ).toThrow('Payment provider "flutterwave" does not support checkout features: recurring');
});

it("enables only fulfillment-time seller transfers after explicit account verification", () => {
  const input = {
    ...hostedOptions(),
    marketplaceTransfers: {
      verified: true as const,
      senderId: "sender_fixture",
      assertSenderFunding: async () => true,
      assertSellerRecipient: async () => true,
    },
  };
  const hosted = createFlutterwaveHostedProvider(input);
  const adapter = createFlutterwaveMarketplaceTransferAdapter(input);
  expect(hosted.provider.capabilities).toMatchObject({
    splits: false,
    sellerTransfers: true,
  });
  expect(hosted.provider.checkoutSupport?.marketplace).toEqual([
    { timing: "fulfillment", feeBearer: "platform" },
  ]);
  expect(adapter).toMatchObject({
    scope: input.scope,
    senderId: input.marketplaceTransfers.senderId,
  });
});

it("passes the explicit sandbox transfer scenario through the marketplace adapter", async () => {
  const transferRequests: Array<RequestInit | undefined> = [];
  const input = {
    ...hostedOptions(),
    fetch: vi.fn<typeof fetch>(async (url, init) => {
      if (
        String(url) ===
        "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
      ) {
        return Response.json({
          access_token: "token-fixture",
          token_type: "Bearer",
          expires_in: 600,
        });
      }
      transferRequests.push(init);
      return Response.json(
        {
          status: "success",
          data: {
            id: "trf_fixture",
            reference: "tc-movement-123456789",
            status: "PENDING",
            source_currency: "NGN",
            destination_currency: "NGN",
            amount: { value: 2700, applies_to: "destination_currency" },
            recipient: { id: "recipient_fixture" },
            sender: { id: "sender_fixture" },
            created_datetime: "2026-12-13T10:02:00.000Z",
          },
        },
        { status: 201 },
      );
    }),
    marketplaceTransfers: {
      verified: true as const,
      senderId: "sender_fixture",
      sandboxScenarioKey: "scenario:successful" as const,
      assertSenderFunding: async () => true,
      assertSellerRecipient: async () => true,
    },
  };
  const adapter = createFlutterwaveMarketplaceTransferAdapter(input);
  expect(
    await adapter.submitOnce({
      sellerId: "seller_fixture",
      recipientId: "recipient_fixture",
      senderId: "sender_fixture",
      reference: "tc-movement-123456789",
      idempotencyKey: "tc-transfer-request-123456789",
      narration: "Seller fulfillment",
      amount: { amount: 2700, currency: "NGN" },
    }),
  ).toMatchObject({ status: "observed" });
  expect(transferRequests).toHaveLength(1);
  expect(new Headers(transferRequests[0]?.headers).get("x-scenario-key")).toBe(
    "scenario:successful",
  );
});

it("refuses to advertise seller transfers without a sender-funding verifier", () => {
  const malformed = {
    ...hostedOptions(),
    marketplaceTransfers: {
      verified: true as const,
      senderId: "sender_fixture",
      assertSellerRecipient: async () => true,
    },
  };
  expect(() =>
    // @ts-expect-error Exercise the runtime guard for JavaScript callers.
    createFlutterwaveHostedProvider(malformed),
  ).toThrow("Invalid Flutterwave hosted provider configuration");
});

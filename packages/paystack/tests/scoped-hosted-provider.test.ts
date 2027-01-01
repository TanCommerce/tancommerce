import { expect, it, vi } from "vite-plus/test";
import { createScopedPaymentProviderRegistry } from "tancommerce/payment-provider";
import { createPaystackHostedProvider } from "../src/index.ts";

const scope = { marketplace: "store", account: "merchant", environment: "test" } as const;
const input = {
  orderDraftId: "order",
  customerEmail: "buyer@example.com",
  amount: { amount: 1000, currency: "NGN" },
  successUrl: "https://store.example/return",
  cancelUrl: "https://store.example/cancel",
  idempotencyKey: "reference-123",
};
const paid = {
  status: true,
  data: {
    id: 123,
    reference: input.idempotencyKey,
    amount: 1000,
    currency: "NGN",
    domain: "test",
    status: "success",
  },
};
function setup(assertAccount = vi.fn(async () => true)) {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/initialize")
      ? Response.json({
          status: true,
          data: {
            reference: input.idempotencyKey,
            authorization_url: "https://checkout.paystack.com/session",
            access_code: "session",
          },
        })
      : String(url).endsWith("/integration/payment_session_timeout")
        ? Response.json({ status: true, data: { payment_session_timeout: 30 } })
        : Response.json(paid),
  );
  const bundle = createPaystackHostedProvider({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://store.example"],
    webhook: { scheme: "current" },
    verifiedCurrencies: ["NGN"],
    assertAccount,
    fetch: fetcher,
  });
  return { ...bundle, assertAccount, fetcher };
}
it("constructs a scoped hosted provider with a matching independently verified readback", async () => {
  const { provider, verify, assertAccount } = setup();
  expect(provider).toMatchObject({
    id: "paystack",
    scope,
    capabilities: { hostedCheckout: true, refunds: false, splits: false },
    checkoutSupport: { currencies: ["NGN"] },
  });
  expect(await provider.initHostedCheckout?.(input)).toMatchObject({
    provider: "paystack",
    sessionId: "session",
  });
  expect(await verify({ reference: input.idempotencyKey, amount: input.amount })).toMatchObject({
    status: "verified_paid",
    paymentId: "123",
  });
  expect(assertAccount).toHaveBeenCalledTimes(2);
});
it("does not call Paystack when the account binding is unavailable or the currency is not verified", async () => {
  const denied = setup(vi.fn(async () => false));
  await expect(denied.provider.initHostedCheckout?.(input)).rejects.toThrow();
  expect(await denied.verify({ reference: input.idempotencyKey, amount: input.amount })).toEqual({
    status: "unresolved",
  });
  expect(denied.fetcher).not.toHaveBeenCalled();
  const unsupported = setup();
  await expect(
    unsupported.provider.initHostedCheckout?.({
      ...input,
      amount: { ...input.amount, currency: "USD" },
    }),
  ).rejects.toThrow();
  expect(unsupported.fetcher).not.toHaveBeenCalled();
});
it("rejects recurring checkout until Paystack plan enrollment is implemented", () => {
  const { provider } = setup();
  expect(provider.capabilities.subscriptions).toBe(false);
  expect(provider.checkoutSupport?.features).not.toContain("recurring");
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, provider);
  expect(() =>
    registry.requireCheckout(scope, "paystack", {
      style: "hosted",
      currency: "NGN",
      paymentMethods: [],
      features: ["recurring"],
    }),
  ).toThrow('Payment provider "paystack" does not support checkout features: recurring');
});
it("exposes a read-only, account-bound credential probe", async () => {
  const { checkConnection, fetcher, assertAccount } = setup();
  expect(await checkConnection()).toEqual({ status: "authenticated" });
  expect(assertAccount).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "https://api.paystack.co/integration/payment_session_timeout",
  );
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "GET", redirect: "error" });
  const denied = setup(vi.fn(async () => false));
  await expect(denied.checkConnection()).rejects.toThrow(
    "Paystack connection could not be verified",
  );
  expect(denied.fetcher).not.toHaveBeenCalled();
});
it("freezes request data before awaiting account checks and redacts account-check errors", async () => {
  const mutable = { ...input, amount: { ...input.amount } };
  const { provider, verify } = setup(
    vi.fn(async () => {
      mutable.idempotencyKey = "other-reference";
      mutable.amount.amount = 1;
      return true;
    }),
  );
  expect(await provider.initHostedCheckout?.(mutable)).toMatchObject({ sessionId: "session" });
  const failed = setup(
    vi.fn(async () => {
      throw new Error("account-secret");
    }),
  );
  await expect(failed.provider.initHostedCheckout?.(input)).rejects.toThrow("unavailable");
  expect(await failed.verify({ reference: input.idempotencyKey, amount: input.amount })).toEqual({
    status: "unresolved",
  });
  expect(verify).toBeTypeOf("function");
});

it("verifies a seller subaccount against the configured Paystack integration and scope", async () => {
  const merchant = { marketplace: "store", account: "463433", environment: "test" } as const;
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      status: true,
      data: {
        integration: 463_433,
        managed_by_integration: 463_433,
        domain: "test",
        subaccount_code: "ACCT_seller",
        active: true,
        is_verified: true,
        currency: "NGN",
        account_number: "secret-bank-number",
      },
    }),
  );
  const bundle = createPaystackHostedProvider({
    scope: merchant,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://store.example"],
    webhook: { scheme: "current" },
    verifiedCurrencies: ["NGN"],
    assertAccount: async () => true,
    fetch: fetcher,
  });
  expect(
    await bundle.inspectSellerCapability({
      scope: merchant,
      subaccount: "ACCT_seller",
      currency: "NGN",
    }),
  ).toEqual({ status: "active" });
  expect(
    await bundle.inspectSellerCapability({
      scope: { ...merchant, marketplace: "other" },
      subaccount: "ACCT_seller",
      currency: "NGN",
    }),
  ).toEqual({ status: "unavailable" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("only advertises account-verified marketplace currencies and freezes the split before account checks", async () => {
  const merchant = { marketplace: "store", account: "463433", environment: "test" } as const;
  const plan = {
    allocation: {
      currency: "NGN",
      payableAmount: 1000,
      platformAmount: 300,
      routing: "payment" as const,
      feeBearer: "platform" as const,
      sellers: [
        { sellerId: "one", amount: 400 },
        { sellerId: "two", amount: 300 },
      ],
    },
    destinations: [
      { sellerId: "one", subaccount: "ACCT_one" },
      { sellerId: "two", subaccount: "ACCT_two" },
    ],
  };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "GET") {
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          active: true,
          is_verified: true,
          currency: "NGN",
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        reference: input.idempotencyKey,
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "session",
      },
    });
  });
  const bundle = createPaystackHostedProvider({
    scope: merchant,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://store.example"],
    webhook: { scheme: "current" },
    verifiedCurrencies: ["NGN", "KES"],
    marketplace: { verifiedCurrencies: ["NGN"], maxSubaccounts: 2 },
    fetch: fetcher,
    assertAccount: async () => {
      plan.allocation.sellers[0].amount = 1;
      return true;
    },
  });
  expect(bundle.provider).toMatchObject({
    capabilities: { splits: true },
    checkoutSupport: {
      currencies: ["NGN"],
      marketplace: [{ timing: "payment", feeBearer: "platform" }],
    },
  });
  await bundle.provider.initHostedMarketplaceCheckout?.(input, plan);
  const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body)).split.subaccounts).toEqual([
    { subaccount: "ACCT_one", share: 400 },
    { subaccount: "ACCT_two", share: 300 },
  ]);
  expect(() =>
    createPaystackHostedProvider({
      scope: merchant,
      apiKey: "sk_test_fixture",
      allowedCallbackOrigins: ["https://store.example"],
      webhook: { scheme: "current" },
      verifiedCurrencies: ["KES"],
      assertAccount: async () => true,
      marketplace: { verifiedCurrencies: ["KES"], maxSubaccounts: 2 },
    }),
  ).toThrow();
});

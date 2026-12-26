import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearPaymentProviders,
  createPaymentProviderRegistry,
  createScopedPaymentProviderRegistry,
  createStripePaymentProvider,
  getPaymentProvider,
  listPaymentProviders,
  mockPaymentProvider,
  registerPaymentProvider,
  requirePaymentProvider,
  requirePaymentProviderCapabilities,
  stripePaymentProvider,
  submitHostedCheckoutOnce,
} from "../src/payment-provider/index.ts";

describe("payment-provider registry", () => {
  beforeEach(() => {
    clearPaymentProviders();
    registerPaymentProvider(stripePaymentProvider);
  });

  it("registers Stripe by default from the payment-provider entry", () => {
    expect(getPaymentProvider("stripe")?.label).toBe("Stripe");
  });

  it("does not advertise Stripe capabilities that are not implemented", () => {
    expect(requirePaymentProvider("stripe").capabilities).toMatchObject({
      hostedCheckout: true,
      onPageCheckout: false,
      refunds: false,
      subscriptions: false,
      connect: false,
      splits: false,
    });
  });

  it("registers additional providers", () => {
    registerPaymentProvider(mockPaymentProvider);
    expect(
      listPaymentProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(["mock", "stripe"]);
  });

  it("rejects a different provider claiming an already registered id", () => {
    const replacement = { ...mockPaymentProvider, id: "stripe" };
    expect(() => registerPaymentProvider(replacement)).toThrow(/already registered/i);
    expect(getPaymentProvider("stripe")).toBe(stripePaymentProvider);
  });

  it("rejects a requested capability before a provider operation", () => {
    expect(() => requirePaymentProviderCapabilities("stripe", ["hostedCheckout"])).not.toThrow();
    expect(() =>
      requirePaymentProviderCapabilities("stripe", ["hostedCheckout", "splits"]),
    ).toThrow(/stripe.*splits/i);
  });

  it("keeps providers for different host scopes isolated", () => {
    const first = createPaymentProviderRegistry();
    const second = createPaymentProviderRegistry();
    const firstProvider = { ...mockPaymentProvider, label: "First" };
    const secondProvider = { ...mockPaymentProvider, label: "Second" };
    first.register(firstProvider);
    second.register(secondProvider);
    expect(first.require("mock")).toBe(firstProvider);
    expect(second.require("mock")).toBe(secondProvider);
    expect(getPaymentProvider("mock")).toBeUndefined();
  });

  it("selects provider instances by marketplace, account and environment without fallback", () => {
    const registry = createScopedPaymentProviderRegistry();
    const testScope = {
      marketplace: "market-a",
      account: "account-a",
      environment: "test",
    } as const;
    const liveScope = { ...testScope, environment: "live" } as const;
    const testProvider = { ...mockPaymentProvider, label: "Test account", scope: testScope };
    const liveProvider = { ...mockPaymentProvider, label: "Live account", scope: liveScope };
    registry.register(testScope, testProvider);
    registry.register(liveScope, liveProvider);
    expect(registry.require(testScope, "mock")).toBe(testProvider);
    expect(registry.require(liveScope, "mock")).toBe(liveProvider);
    expect(() => registry.require({ ...testScope, account: "account-b" }, "mock")).toThrow();
    expect(() => registry.require({ ...testScope, marketplace: "market-b" }, "mock")).toThrow();
  });

  it("checks capabilities against the selected account rather than another scope", () => {
    const registry = createScopedPaymentProviderRegistry();
    const testScope = { marketplace: "market", account: "account", environment: "test" } as const;
    const liveScope = { ...testScope, environment: "live" } as const;
    const supported = { ...stripePaymentProvider, id: "example", scope: testScope };
    const unsupported = { ...mockPaymentProvider, id: "example", scope: liveScope };
    registry.register(testScope, supported);
    registry.register(liveScope, unsupported);
    expect(registry.requireCapabilities(testScope, "example", ["hostedCheckout"])).toBe(supported);
    expect(() => registry.requireCapabilities(liveScope, "example", ["hostedCheckout"])).toThrow(
      /hostedCheckout/,
    );
  });

  it("rejects an unsupported currency for the selected account before checkout", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "account", environment: "test" } as const;
    const initiate = vi.fn();
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: { currencies: ["NGN"], paymentMethods: ["card"], features: [] },
    };
    registry.register(scope, provider);
    expect(() =>
      registry.requireCheckout(scope, "mock", {
        style: "hosted",
        currency: "USD",
        paymentMethods: ["card"],
        features: [],
      }),
    ).toThrow(/currency/i);
    expect(initiate).not.toHaveBeenCalled();
  });

  it("requires every requested payment method and checkout feature", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "account", environment: "test" } as const;
    const initiate = vi.fn();
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: {
        currencies: ["NGN"],
        paymentMethods: ["card"],
        features: ["customer_details", "shipping"] as const,
      },
    };
    registry.register(scope, provider);
    const base = {
      style: "hosted",
      currency: "NGN",
      paymentMethods: ["card"],
      features: ["shipping"],
    } as const;
    expect(registry.requireCheckout(scope, "mock", base)).toBe(provider);
    expect(() =>
      registry.requireCheckout(scope, "mock", {
        ...base,
        paymentMethods: ["card", "bank_transfer"],
      }),
    ).toThrow(/bank_transfer/);
    expect(() =>
      registry.requireCheckout(scope, "mock", { ...base, features: ["shipping", "promotions"] }),
    ).toThrow(/promotions/);
    expect(() =>
      registry.requireCheckout(scope, "mock", { ...base, features: ["inclusive_tax"] }),
    ).toThrow(/inclusive_tax/);
    expect(() => registry.requireCheckout(scope, "mock", { ...base, style: "on_page" })).toThrow(
      /onPageCheckout/,
    );
    expect(initiate).not.toHaveBeenCalled();
  });

  it("does not infer a marketplace fee or timing combination from generic checkout support", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "account", environment: "test" } as const;
    const initiate = vi.fn();
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: {
        currencies: ["NGN"],
        paymentMethods: ["card"],
        features: [],
        marketplace: [{ timing: "payment", feeBearer: "platform" }] as const,
      },
    };
    registry.register(scope, provider);
    expect(() =>
      registry.requireCheckout(scope, "mock", {
        style: "hosted",
        currency: "NGN",
        paymentMethods: ["card"],
        features: [],
        marketplace: { timing: "payment", feeBearer: "platform" },
      }),
    ).toThrow(/marketplace/i);
    expect(initiate).not.toHaveBeenCalled();
  });

  it("rejects unknown checkout requirements instead of silently dropping them", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "account", environment: "test" } as const;
    const initiate = vi.fn();
    registry.register(scope, {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: { currencies: ["NGN"], paymentMethods: ["card"], features: [] },
    });
    const requirements = {
      style: "hosted" as const,
      currency: "NGN",
      paymentMethods: ["card"],
      features: [],
      newUnrecognizedRequirement: true,
    };
    expect(() => registry.requireCheckout(scope, "mock", requirements)).toThrow(
      /invalid checkout requirements/i,
    );
    expect(initiate).not.toHaveBeenCalled();
  });

  it("does not accept a capability added to a provider after registration without an operation", () => {
    const registry = createPaymentProviderRegistry();
    const provider = {
      id: "mutable",
      label: "Mutable",
      capabilities: { hostedCheckout: false },
      verifyWebhook: mockPaymentProvider.verifyWebhook,
    };
    registry.register(provider);
    provider.capabilities.hostedCheckout = true;
    expect(() => registry.requireCapabilities("mutable", ["hostedCheckout"])).toThrow(
      /hostedCheckout/,
    );
  });

  it("does not resolve a provider whose identity changed after registration", () => {
    const registry = createPaymentProviderRegistry();
    const provider = { ...mockPaymentProvider, id: "original" };
    registry.register(provider);
    provider.id = "replacement";
    expect(() => registry.require("original")).toThrow(/identity/i);
  });

  it("rejects registering an account-bound provider in a different scope", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "acct_a", environment: "test" } as const;
    const provider = createStripePaymentProvider({ scope, secretKey: "sk_test_fixture" });
    expect(() => registry.register({ ...scope, account: "acct_b" }, provider)).toThrow(/scope/i);
    expect(() => registry.require({ ...scope, account: "acct_b" }, "stripe")).toThrow();
  });

  it("rejects use of a scoped provider after its binding is removed", () => {
    const registry = createScopedPaymentProviderRegistry();
    const scope = { marketplace: "market", account: "acct_a", environment: "test" } as const;
    const provider = createStripePaymentProvider({ scope, secretKey: "sk_test_fixture" });
    registry.register(scope, provider);
    Reflect.deleteProperty(provider, "scope");
    expect(() => registry.require(scope, "stripe")).toThrow(/scope/i);
  });

  it("rejects Stripe credentials from the wrong environment before registration", () => {
    expect(() =>
      createStripePaymentProvider({
        scope: { marketplace: "market", account: "acct_a", environment: "live" },
        secretKey: "sk_test_fixture",
      }),
    ).toThrow(/environment/i);
  });

  it("rejects an empty marketplace when configuring a scoped Stripe provider", () => {
    expect(() =>
      createStripePaymentProvider({
        scope: { marketplace: " ", account: "acct_a", environment: "test" },
        secretKey: "sk_test_fixture",
      }),
    ).toThrow(/scope/i);
  });

  it("rejects hosted-checkout capability without a hosted-checkout operation", () => {
    const incomplete = {
      ...mockPaymentProvider,
      id: "incomplete",
      capabilities: { hostedCheckout: true },
    };
    expect(() => registerPaymentProvider(incomplete)).toThrow(/hostedCheckout/i);
    expect(getPaymentProvider("incomplete")).toBeUndefined();
  });

  it("rejects refund capability without a refund operation", () => {
    const incomplete = {
      id: "incomplete",
      label: "Incomplete",
      capabilities: { refunds: true },
      verifyWebhook: mockPaymentProvider.verifyWebhook,
    };
    expect(() => registerPaymentProvider(incomplete)).toThrow(/refunds/i);
    expect(getPaymentProvider("incomplete")).toBeUndefined();
  });

  it("rejects on-page checkout capability without a charge operation", () => {
    const incomplete = {
      id: "incomplete",
      label: "Incomplete",
      capabilities: { onPageCheckout: true },
      verifyWebhook: mockPaymentProvider.verifyWebhook,
    };
    expect(() => registerPaymentProvider(incomplete)).toThrow(/onPageCheckout/i);
    expect(getPaymentProvider("incomplete")).toBeUndefined();
  });

  it("rejects marketplace capability claims before a marketplace contract exists", () => {
    const incomplete = {
      ...mockPaymentProvider,
      id: "incomplete",
      capabilities: { splits: true },
    };
    expect(() => registerPaymentProvider(incomplete)).toThrow(/splits/i);
    expect(getPaymentProvider("incomplete")).toBeUndefined();
  });

  it.each(["connect", "subscriptions"] as const)(
    "rejects %s capability without a corresponding contract",
    (capability) => {
      const incomplete = {
        ...mockPaymentProvider,
        id: "incomplete",
        capabilities: { [capability]: true },
      };
      expect(() => registerPaymentProvider(incomplete)).toThrow(new RegExp(capability, "i"));
      expect(getPaymentProvider("incomplete")).toBeUndefined();
    },
  );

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

describe("provider initiation outcome", () => {
  const scope = { marketplace: "market", account: "account", environment: "test" } as const;
  const support = { currencies: ["USD"], paymentMethods: ["card"], features: [] };
  const requirements = {
    style: "hosted",
    currency: "USD",
    paymentMethods: ["card"],
    features: [],
  } as const;

  it("passes the negotiated checkout requirements to the provider operation", async () => {
    const initiate = vi.fn(async () => ({
      provider: "mock",
      url: "https://checkout.example.test",
    }));
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: support,
    };
    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      requirements,
    );
    expect(result.state).toBe("created");
    expect(initiate).toHaveBeenCalledWith(expect.objectContaining({ requirements }));
  });

  it("starts fulfillment-time marketplace checkout through the ordinary hosted payment", async () => {
    const initiate = vi.fn(async () => ({
      provider: "flutterwave",
      url: "https://checkout.example.test",
    }));
    const fulfillmentRequirements = {
      ...requirements,
      marketplace: { timing: "fulfillment", feeBearer: "platform" },
    } as const;
    const provider = {
      ...mockPaymentProvider,
      id: "flutterwave",
      scope,
      capabilities: { hostedCheckout: true, sellerTransfers: true },
      initHostedCheckout: initiate,
      checkoutSupport: {
        ...support,
        marketplace: [{ timing: "fulfillment" as const, feeBearer: "platform" as const }],
      },
    };

    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      fulfillmentRequirements,
    );

    expect(result.state).toBe("created");
    expect(initiate).toHaveBeenCalledOnce();
    expect(initiate).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: fulfillmentRequirements }),
    );
  });

  it("requires a provider split plan for payment-time marketplace checkout", async () => {
    const initiate = vi.fn(async () => ({
      provider: "paystack",
      url: "https://checkout.example.test",
    }));
    const paymentRequirements = {
      ...requirements,
      marketplace: { timing: "payment", feeBearer: "platform" },
    } as const;
    const provider = {
      ...mockPaymentProvider,
      id: "paystack",
      scope,
      capabilities: { hostedCheckout: true, splits: true },
      initHostedCheckout: initiate,
      initHostedMarketplaceCheckout: vi.fn(async () => ({
        provider: "paystack",
        url: "https://checkout.example.test",
      })),
      checkoutSupport: {
        ...support,
        marketplace: [{ timing: "payment" as const, feeBearer: "platform" as const }],
      },
    };

    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      paymentRequirements,
    );

    expect(result).toEqual({ state: "not_started", reason: "unsupported" });
    expect(initiate).not.toHaveBeenCalled();
    expect(provider.initHostedMarketplaceCheckout).not.toHaveBeenCalled();
  });

  it("rejects a checkout split plan for fulfillment-time marketplace routing", async () => {
    const initiate = vi.fn(async () => ({
      provider: "flutterwave",
      url: "https://checkout.example.test",
    }));
    const split = vi.fn(async () => ({
      provider: "flutterwave",
      url: "https://checkout.example.test",
    }));
    const fulfillmentRequirements = {
      ...requirements,
      marketplace: { timing: "fulfillment", feeBearer: "platform" },
    } as const;
    const provider = {
      ...mockPaymentProvider,
      id: "flutterwave",
      scope,
      capabilities: { hostedCheckout: true, sellerTransfers: true },
      initHostedCheckout: initiate,
      initHostedMarketplaceCheckout: split,
      checkoutSupport: {
        ...support,
        marketplace: [{ timing: "fulfillment" as const, feeBearer: "platform" as const }],
      },
    };
    const paymentPlan = {
      allocation: {
        currency: "USD",
        payableAmount: 100,
        platformAmount: 10,
        routing: "payment",
        feeBearer: "platform",
        sellers: [{ sellerId: "seller-1", amount: 90 }],
      },
      destinations: [{ sellerId: "seller-1", subaccount: "acct_seller" }],
    } as const;

    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      fulfillmentRequirements,
      paymentPlan,
    );

    expect(result).toEqual({ state: "not_started", reason: "unsupported" });
    expect(initiate).not.toHaveBeenCalled();
    expect(split).not.toHaveBeenCalled();
  });

  it("passes a stable amount snapshot to an asynchronous provider", async () => {
    let release: (() => void) | undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observed = 0;
    const initiate = vi.fn(async (input: { amount: { amount: number } }) => {
      await wait;
      observed = input.amount.amount;
      return { provider: "mock", url: "https://checkout.example.test" };
    });
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: support,
    };
    const input = {
      amount: { amount: 100, currency: "USD" },
      orderDraftId: "attempt",
      customerEmail: "shopper@example.test",
      idempotencyKey: "original-reference",
      successUrl: "https://store.example.test/success",
      cancelUrl: "https://store.example.test/cancel",
    };
    const pending = submitHostedCheckoutOnce(provider, input, requirements);
    input.amount.amount = 1;
    release?.();
    expect((await pending).state).toBe("created");
    expect(observed).toBe(100);
  });

  it("does not submit when the requested currency differs from the charge currency", async () => {
    const initiate = vi.fn(async () => ({
      provider: "mock",
      url: "https://checkout.example.test",
    }));
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: { currencies: ["USD", "NGN"], paymentMethods: ["card"], features: [] },
    };
    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      { ...requirements, currency: "NGN" },
    );
    expect(result).toMatchObject({ state: "not_started", reason: "unsupported" });
    expect(initiate).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "does not submit an invalid minor-unit amount %s",
    async (amount) => {
      const initiate = vi.fn(async () => ({
        provider: "mock",
        url: "https://checkout.example.test",
      }));
      const provider = {
        ...mockPaymentProvider,
        scope,
        capabilities: { hostedCheckout: true },
        initHostedCheckout: initiate,
        checkoutSupport: support,
      };
      const result = await submitHostedCheckoutOnce(
        provider,
        {
          amount: { amount, currency: "USD" },
          orderDraftId: "attempt",
          customerEmail: "shopper@example.test",
          idempotencyKey: "original-reference",
          successUrl: "https://store.example.test/success",
          cancelUrl: "https://store.example.test/cancel",
        },
        requirements,
      );
      expect(result).toMatchObject({ state: "not_started" });
      expect(initiate).not.toHaveBeenCalled();
    },
  );
  it("does not submit when checkout requirements reject the currency", async () => {
    const initiate = vi.fn(async () => ({
      provider: "mock",
      url: "https://checkout.example.test",
    }));
    const provider = {
      ...mockPaymentProvider,
      scope: { marketplace: "market", account: "account", environment: "test" } as const,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: { currencies: ["NGN"], paymentMethods: ["card"], features: [] },
    };
    const outcome = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: "original-reference",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      { style: "hosted", currency: "USD", paymentMethods: ["card"], features: [] },
    );
    expect(outcome).toMatchObject({ state: "not_started", reason: "unsupported" });
    expect(initiate).not.toHaveBeenCalled();
  });
  it("returns an unknown outcome with the original reference after a lost response", async () => {
    const initiate = vi.fn(async () => {
      throw new Error("secret details must not escape");
    });
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: support,
    };
    const input = {
      amount: { amount: 100, currency: "USD" },
      orderDraftId: "attempt",
      customerEmail: "shopper@example.test",
      idempotencyKey: "original-reference",
      successUrl: "https://store.example.test/success",
      cancelUrl: "https://store.example.test/cancel",
    };
    expect(await submitHostedCheckoutOnce(provider, input, requirements)).toEqual({
      state: "unknown",
      reference: "original-reference",
    });
    expect(initiate).toHaveBeenCalledTimes(1);
  });

  it("does not call a provider without a stable reference or hosted support", async () => {
    const initiate = vi.fn(async () => ({
      provider: "mock",
      url: "https://checkout.example.test",
    }));
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: support,
    };
    const input = {
      amount: { amount: 100, currency: "USD" },
      orderDraftId: "attempt",
      customerEmail: "shopper@example.test",
      successUrl: "https://store.example.test/success",
      cancelUrl: "https://store.example.test/cancel",
    };
    expect(await submitHostedCheckoutOnce(provider, input, requirements)).toEqual({
      state: "not_started",
      reason: "missing_reference",
    });
    expect(
      await submitHostedCheckoutOnce(
        { ...mockPaymentProvider, scope },
        {
          ...input,
          idempotencyKey: "original-reference",
        },
        requirements,
      ),
    ).toEqual({ state: "not_started", reason: "unsupported" });
    expect(initiate).not.toHaveBeenCalled();
  });

  it("does not submit a reference with ambiguous surrounding whitespace", async () => {
    const initiate = vi.fn(async () => ({
      provider: "mock",
      url: "https://checkout.example.test",
    }));
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: initiate,
      checkoutSupport: support,
    };
    const result = await submitHostedCheckoutOnce(
      provider,
      {
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "attempt",
        customerEmail: "shopper@example.test",
        idempotencyKey: " ref ",
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      },
      requirements,
    );
    expect(result).toEqual({ state: "not_started", reason: "missing_reference" });
    expect(initiate).not.toHaveBeenCalled();
  });

  it("keeps a malformed provider response unknown after submission", async () => {
    const provider = {
      ...mockPaymentProvider,
      scope,
      capabilities: { hostedCheckout: true },
      initHostedCheckout: async () => ({ provider: "other", url: "https://checkout.example.test" }),
      checkoutSupport: support,
    };
    expect(
      await submitHostedCheckoutOnce(
        provider,
        {
          amount: { amount: 100, currency: "USD" },
          orderDraftId: "attempt",
          customerEmail: "shopper@example.test",
          idempotencyKey: "original-reference",
          successUrl: "https://store.example.test/success",
          cancelUrl: "https://store.example.test/cancel",
        },
        requirements,
      ),
    ).toEqual({ state: "unknown", reference: "original-reference" });
  });
});

describe("hosted Stripe Checkout", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does not start checkout if scoped credentials resolve to a different Stripe account", async () => {
    const fetch = vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.headers.get("authorization")).toBe("Bearer sk_test_account_a");
      expect(new URL(request.url).pathname).toBe("/v1/account");
      return Response.json({ id: "acct_other" });
    });
    vi.stubGlobal("fetch", fetch);
    const provider = createStripePaymentProvider({
      scope: { marketplace: "market", account: "acct_expected", environment: "test" },
      secretKey: "sk_test_account_a",
    });
    await expect(
      provider.initHostedCheckout?.({
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "fixture",
        customerEmail: "shopper@example.test",
        idempotencyKey: "checkout-fixture",
        expiresAt: Math.floor(Date.now() / 1000) + 45 * 60,
        successUrl: "https://store.example.test/checkout/result",
        cancelUrl: "https://store.example.test/checkout/result",
      }),
    ).rejects.toThrow(/account/i);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a scoped Stripe session whose amount does not match the requested checkout", async () => {
    const fetch = vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === "/v1/account") {
        return Response.json({ id: "acct_expected" });
      }
      return Response.json({
        id: "cs_test_1",
        url: "https://checkout.stripe.com/c/pay/cs_test_1",
        livemode: false,
        mode: "payment",
        amount_total: 1,
        currency: "usd",
        expires_at: 2_000_000_000,
        metadata: { checkoutAttemptId: "fixture" },
      });
    });
    vi.stubGlobal("fetch", fetch);
    const provider = createStripePaymentProvider({
      scope: { marketplace: "market", account: "acct_expected", environment: "test" },
      secretKey: "sk_test_fixture",
    });
    await expect(
      provider.initHostedCheckout?.({
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "fixture",
        customerEmail: "shopper@example.test",
        idempotencyKey: "checkout-fixture",
        expiresAt: 2_000_000_000,
        successUrl: "https://store.example.test/checkout/result",
        cancelUrl: "https://store.example.test/checkout/result",
      }),
    ).rejects.toThrow(/match/i);
  });

  it("uses the bound credentials and returns a matching scoped Stripe session", async () => {
    const authorizations: Array<string | null> = [];
    const idempotencyKeys: Array<string | null> = [];
    vi.stubGlobal("fetch", async (input: URL | Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      authorizations.push(request.headers.get("authorization"));
      if (new URL(request.url).pathname === "/v1/account") {
        return Response.json({ id: "acct_expected" });
      }
      idempotencyKeys.push(request.headers.get("idempotency-key"));
      return Response.json({
        id: "cs_test_1",
        url: "https://checkout.stripe.com/c/pay/cs_test_1",
        livemode: false,
        mode: "payment",
        status: "open",
        amount_total: 100,
        currency: "usd",
        expires_at: 2_000_000_000,
        metadata: { checkoutAttemptId: "fixture" },
      });
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_other");
    const provider = createStripePaymentProvider({
      scope: { marketplace: "market", account: "acct_expected", environment: "test" },
      secretKey: "sk_test_bound",
    });
    const result = await provider.initHostedCheckout?.({
      amount: { amount: 100, currency: "USD" },
      orderDraftId: "fixture",
      customerEmail: "shopper@example.test",
      idempotencyKey: "checkout-fixture",
      expiresAt: 2_000_000_000,
      successUrl: "https://store.example.test/checkout/result",
      cancelUrl: "https://store.example.test/checkout/result",
    });
    expect(result).toMatchObject({ provider: "stripe", sessionId: "cs_test_1" });
    expect(authorizations).toEqual(["Bearer sk_test_bound", "Bearer sk_test_bound"]);
    expect(idempotencyKeys).toEqual(["checkout-fixture"]);
  });

  it("rejects a live-prefixed session returned to a test-scoped Stripe account", async () => {
    vi.stubGlobal("fetch", async (input: URL | Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === "/v1/account") {
        return Response.json({ id: "acct_expected" });
      }
      return Response.json({
        id: "cs_live_1",
        url: "https://checkout.stripe.com/c/pay/cs_live_1",
        livemode: false,
        mode: "payment",
        status: "open",
        amount_total: 100,
        currency: "usd",
        expires_at: 2_000_000_000,
        metadata: { checkoutAttemptId: "fixture" },
      });
    });
    const provider = createStripePaymentProvider({
      scope: { marketplace: "market", account: "acct_expected", environment: "test" },
      secretKey: "sk_test_fixture",
    });
    await expect(
      provider.initHostedCheckout?.({
        amount: { amount: 100, currency: "USD" },
        orderDraftId: "fixture",
        customerEmail: "shopper@example.test",
        idempotencyKey: "checkout-fixture",
        expiresAt: 2_000_000_000,
        successUrl: "https://store.example.test/success",
        cancelUrl: "https://store.example.test/cancel",
      }),
    ).rejects.toThrow(/match/i);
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

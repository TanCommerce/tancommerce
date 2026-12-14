import type {
  HostedCheckoutInput,
  HostedCheckoutResult,
  HostedMarketplacePlan,
  PaymentProviderScope,
  ScopedPaymentProvider,
} from "tancommerce/payment-provider";
import { createPaystackHostedClient } from "./provider.ts";
import type { PaystackHostedClientOptions } from "./provider.ts";
import { createPaystackWebhookVerifier } from "./webhook.ts";
import type { PaystackWebhookOptions } from "./webhook.ts";
import { createPaystackRefundClient } from "./refunds.ts";

export type PaystackHostedProviderOptions = PaystackHostedClientOptions & {
  webhook: PaystackWebhookOptions;
  /** Only currencies verified for this specific account and environment. */
  verifiedCurrencies: ReadonlyArray<string>;
  /** Confirm the configured credentials belong to this account using trusted host evidence. */
  assertAccount: (scope: Readonly<PaymentProviderScope>) => boolean | Promise<boolean>;
  /** Verified on this account and environment, including its maximum number of split recipients. */
  marketplace?: { verifiedCurrencies: ReadonlyArray<string>; maxSubaccounts: number };
};
export type PaystackHostedProvider = {
  checkConnection: () => Promise<{ status: "authenticated" }>;
  provider: ScopedPaymentProvider & {
    initHostedCheckout: (input: HostedCheckoutInput) => Promise<HostedCheckoutResult>;
  };
  verify: (input: { reference: string; amount: HostedCheckoutInput["amount"] }) => Promise<
    | { status: "unresolved" }
    | {
        status: "verified_paid";
        reference: string;
        paymentId: string;
        amount: HostedCheckoutInput["amount"];
      }
  >;
  inspectSellerCapability: (input: {
    scope: PaymentProviderScope;
    subaccount: string;
    currency: string;
  }) => Promise<{ status: "active" | "inactive" | "unverified" | "unavailable" }>;
};
const supported = new Set(["GHS", "KES", "NGN", "ZAR", "USD"]);

/** Opt-in single-merchant hosted provider. This does not enable seller splits or refunds. */
export function createPaystackHostedProvider(
  options: PaystackHostedProviderOptions,
): PaystackHostedProvider {
  const scope = Object.freeze({ ...options.scope });
  const currencies = [...options.verifiedCurrencies];
  const marketplace = options.marketplace && {
    verifiedCurrencies: [...options.marketplace.verifiedCurrencies],
    maxSubaccounts: options.marketplace.maxSubaccounts,
  };
  if (
    !scope.marketplace ||
    scope.marketplace !== scope.marketplace.trim() ||
    !scope.account ||
    scope.account !== scope.account.trim() ||
    !["test", "live"].includes(scope.environment) ||
    typeof options.assertAccount !== "function" ||
    currencies.length < 1 ||
    currencies.length > supported.size ||
    new Set(currencies).size !== currencies.length ||
    currencies.some((currency) => !supported.has(currency)) ||
    (marketplace &&
      (!Number.isSafeInteger(marketplace.maxSubaccounts) ||
        marketplace.maxSubaccounts < 2 ||
        marketplace.maxSubaccounts > 100 ||
        marketplace.verifiedCurrencies.length < 1 ||
        new Set(marketplace.verifiedCurrencies).size !== marketplace.verifiedCurrencies.length ||
        marketplace.verifiedCurrencies.some(
          (currency) => !currencies.includes(currency) || currency === "KES",
        )))
  ) {
    throw new Error("Invalid Paystack hosted provider configuration");
  }
  const client = createPaystackHostedClient({ ...options, scope });
  const assertAccount = options.assertAccount;
  const verifyWebhook = createPaystackWebhookVerifier(options.webhook);
  async function accountAvailable() {
    try {
      return (await assertAccount(scope)) === true;
    } catch {
      return false;
    }
  }
  async function initialize(value: HostedCheckoutInput) {
    const input = structuredClone(value);
    if (!currencies.includes(input.amount.currency) || !(await accountAvailable())) {
      throw new Error("Paystack account is unavailable");
    }
    return client.initialize(input);
  }
  async function checkConnection() {
    if (!(await accountAvailable())) {
      throw new Error("Paystack connection could not be verified");
    }
    return client.checkConnection();
  }
  async function initializeMarketplace(value: HostedCheckoutInput, plan: HostedMarketplacePlan) {
    const input = structuredClone(value);
    const frozenPlan = structuredClone(plan);
    if (
      !marketplace ||
      !marketplace.verifiedCurrencies.includes(input.amount.currency) ||
      !(await accountAvailable())
    ) {
      throw new Error("Paystack marketplace account is unavailable");
    }
    return client.initializeMarketplace(input, {
      ...frozenPlan,
      maxSubaccounts: marketplace.maxSubaccounts,
    });
  }
  const provider: ScopedPaymentProvider & { initHostedCheckout: typeof initialize } = Object.freeze(
    {
      id: "paystack",
      label: "Paystack",
      scope,
      capabilities: Object.freeze({
        hostedCheckout: true,
        onPageCheckout: false,
        refunds: false,
        subscriptions: false,
        connect: false,
        splits: Boolean(marketplace),
      }),
      checkoutSupport: Object.freeze({
        currencies: Object.freeze([...(marketplace?.verifiedCurrencies ?? currencies)]),
        paymentMethods: Object.freeze([]),
        features: Object.freeze([]),
        ...(marketplace && {
          marketplace: Object.freeze([
            { timing: "payment" as const, feeBearer: "platform" as const },
          ]),
        }),
      }),
      initHostedCheckout: initialize,
      ...(marketplace && { initHostedMarketplaceCheckout: initializeMarketplace }),
      verifyWebhook,
    },
  );
  return Object.freeze({
    checkConnection,
    provider,
    async inspectSellerCapability(value: {
      scope: PaymentProviderScope;
      subaccount: string;
      currency: string;
    }): Promise<{ status: "active" | "inactive" | "unverified" | "unavailable" }> {
      const input = { ...value, scope: { ...value.scope } };
      if (
        input.scope.marketplace !== scope.marketplace ||
        input.scope.account !== scope.account ||
        input.scope.environment !== scope.environment ||
        !currencies.includes(input.currency) ||
        !(await accountAvailable())
      ) {
        return { status: "unavailable" as const };
      }
      const result = await client.inspectSubaccount({
        subaccount: input.subaccount,
        currency: input.currency,
      });
      return { status: result.status };
    },
    async verify(value: Parameters<typeof client.verify>[0]) {
      const input = { ...value, amount: { ...value.amount } };
      if (!currencies.includes(input.amount.currency) || !(await accountAvailable())) {
        return { status: "unresolved" as const };
      }
      return client.verify(input);
    },
  });
}

/** Enable only after this account's split-refund funding and operation are independently verified. */
export function createPaystackMarketplaceRefundAdapter(
  options: PaystackHostedProviderOptions & { verifiedSplitRefunds: true },
) {
  if (options.verifiedSplitRefunds !== true || !options.marketplace) {
    throw new Error("Paystack marketplace refunds are not verified for this account");
  }
  const bundle = createPaystackHostedProvider(options);
  const scope = bundle.provider.scope;
  const currencies = new Set(options.marketplace.verifiedCurrencies);
  const refundClient = createPaystackRefundClient({
    scope,
    apiKey: options.apiKey,
    fetch: options.fetch,
  });
  const assertAccount = options.assertAccount;
  async function available(currency: string) {
    try {
      return currencies.has(currency) && (await assertAccount(scope)) === true;
    } catch {
      return false;
    }
  }
  return Object.freeze({
    scope,
    verify: bundle.verify,
    async submitOnce(value: Parameters<typeof refundClient.submitOnce>[0]) {
      const input = structuredClone(value);
      if (!(await available(input.amount.currency))) {
        return { status: "not_started" as const };
      }
      return refundClient.submitOnce(input);
    },
    async inspect(value: Parameters<typeof refundClient.inspect>[0]) {
      const input = structuredClone(value);
      if (!(await available(input.amount.currency))) {
        return { status: "unresolved" as const };
      }
      return refundClient.inspect(input);
    },
  });
}

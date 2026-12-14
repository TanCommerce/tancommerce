import type {
  HostedCheckoutInput,
  HostedCheckoutResult,
  ScopedPaymentProvider,
} from "tancommerce/payment-provider";
import { createFlutterwaveOrderClient } from "./orders.ts";
import type { FlutterwaveOrderClientOptions } from "./orders.ts";
import { createFlutterwavePaymentVerifier } from "./payment-verifier.ts";
import type { FlutterwavePaymentVerifierOptions } from "./payment-verifier.ts";
import { verifyFlutterwaveWebhook } from "./webhook.ts";
import { createFlutterwaveRefundClient } from "./refunds.ts";
import { createFlutterwaveTransferClient } from "./transfers.ts";
import type { FlutterwaveSandboxTransferScenarioKey } from "./transfers.ts";

const supported = new Set(["NGN", "GHS", "KES", "ZAR", "USD", "EUR", "GBP"]);

export type FlutterwaveHostedProviderOptions = FlutterwavePaymentVerifierOptions &
  Pick<FlutterwaveOrderClientOptions, "prepareOrder"> & {
    verifiedPaymentMethods: ReadonlyArray<string>;
    marketplaceTransfers?: {
      verified: true;
      senderId: string;
      sandboxScenarioKey?: FlutterwaveSandboxTransferScenarioKey;
      assertSenderFunding: Parameters<
        typeof createFlutterwaveTransferClient
      >[0]["assertSenderFunding"];
      assertSellerRecipient: Parameters<
        typeof createFlutterwaveTransferClient
      >[0]["assertSellerRecipient"];
    };
  };
export type FlutterwaveHostedProvider = {
  checkConnection: () => Promise<{ status: "authenticated" }>;
  provider: ScopedPaymentProvider & {
    initHostedCheckout: (input: HostedCheckoutInput) => Promise<HostedCheckoutResult>;
  };
  verify: ReturnType<typeof createFlutterwavePaymentVerifier>;
  transfers?: ReturnType<typeof createFlutterwaveTransferClient>;
};

/**
 * Opt-in v4 Orchestrator provider. Seller transfers require explicit account, sender and
 * seller-recipient verification and use fulfillment-time payouts, never checkout splits.
 */
export function createFlutterwaveHostedProvider(
  options: FlutterwaveHostedProviderOptions,
): FlutterwaveHostedProvider {
  const scope = Object.freeze({ ...options.scope });
  const currencies = [...options.verifiedCurrencies];
  const paymentMethods = [...options.verifiedPaymentMethods];
  if (
    !scope.marketplace ||
    !scope.account ||
    !["test", "live"].includes(scope.environment) ||
    typeof options.assertAccount !== "function" ||
    typeof options.assertPaymentOwnership !== "function" ||
    (options.marketplaceTransfers !== undefined &&
      (!options.marketplaceTransfers.verified ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(options.marketplaceTransfers.senderId) ||
        typeof options.marketplaceTransfers.assertSenderFunding !== "function")) ||
    currencies.length < 1 ||
    currencies.length > supported.size ||
    new Set(currencies).size !== currencies.length ||
    currencies.some((currency) => !supported.has(currency)) ||
    paymentMethods.length < 1 ||
    paymentMethods.length > 32 ||
    new Set(paymentMethods).size !== paymentMethods.length ||
    paymentMethods.some((method) => !/^[a-z][a-z0-9_-]{0,63}$/.test(method))
  ) {
    throw new Error("Invalid Flutterwave hosted provider configuration");
  }
  const client = createFlutterwaveOrderClient({
    ...options,
    scope,
    verifiedCurrencies: currencies,
    verifiedPaymentMethods: paymentMethods,
  });
  const verify = createFlutterwavePaymentVerifier({
    ...options,
    scope,
    verifiedCurrencies: currencies,
  });
  const transfers = options.marketplaceTransfers?.verified
    ? createFlutterwaveTransferClient({
        ...options,
        scope,
        verifiedCurrencies: currencies,
        sandboxScenarioKey: options.marketplaceTransfers.sandboxScenarioKey,
        assertSenderFunding: options.marketplaceTransfers.assertSenderFunding,
        assertSellerRecipient: options.marketplaceTransfers.assertSellerRecipient,
      })
    : undefined;
  async function initialize(value: HostedCheckoutInput) {
    const input = structuredClone(value);
    const reference = input.idempotencyKey;
    if (!reference) {
      throw new Error("Flutterwave checkout reference is missing");
    }
    const result = await client.initialize({ ...input, reference });
    if ("status" in result) {
      throw new Error("Flutterwave v4 redirect checkout is unresolved");
    }
    return result;
  }
  const provider: ScopedPaymentProvider & { initHostedCheckout: typeof initialize } = Object.freeze(
    {
      id: "flutterwave",
      label: "Flutterwave",
      scope,
      capabilities: Object.freeze({
        hostedCheckout: true,
        onPageCheckout: false,
        refunds: false,
        subscriptions: false,
        connect: false,
        splits: false,
        sellerTransfers: Boolean(transfers),
      }),
      checkoutSupport: Object.freeze({
        currencies: Object.freeze(currencies),
        paymentMethods: Object.freeze(paymentMethods),
        features: Object.freeze([]),
        ...(transfers && {
          marketplace: Object.freeze([
            { timing: "fulfillment" as const, feeBearer: "platform" as const },
          ]),
        }),
      }),
      initHostedCheckout: initialize,
      verifyWebhook: verifyFlutterwaveWebhook,
    },
  );
  return Object.freeze({
    checkConnection: () => client.checkConnection(),
    provider,
    verify,
    transfers,
  });
}

/**
 * Adapter for TanCommerce's durable fulfillment-time payout worker. The host must only enable
 * this after verifying sender funding and seller-owned recipient mappings for the same account.
 */
export function createFlutterwaveMarketplaceTransferAdapter(
  options: FlutterwaveHostedProviderOptions & {
    marketplaceTransfers: {
      verified: true;
      senderId: string;
      sandboxScenarioKey?: FlutterwaveSandboxTransferScenarioKey;
      assertSenderFunding: Parameters<
        typeof createFlutterwaveTransferClient
      >[0]["assertSenderFunding"];
      assertSellerRecipient: Parameters<
        typeof createFlutterwaveTransferClient
      >[0]["assertSellerRecipient"];
    };
  },
) {
  const bundle = createFlutterwaveHostedProvider(options);
  if (!bundle.transfers) {
    throw new Error("Flutterwave fulfillment-time seller transfers are not configured");
  }
  return Object.freeze({
    scope: bundle.provider.scope,
    senderId: options.marketplaceTransfers.senderId,
    verifyPayment: bundle.verify,
    submitOnce: bundle.transfers.submitOnce,
    inspectByReference: bundle.transfers.inspectByReference,
  });
}

export type { FlutterwavePaymentVerifierOptions };

/**
 * Account-bound adapter for the core's durable marketplace refund worker. The explicit account
 * attestation is required because provider refund support and seller recovery are separate facts.
 */
export function createFlutterwaveMarketplaceRefundAdapter(
  options: FlutterwaveHostedProviderOptions & { verifiedMarketplaceRefunds: true },
) {
  if (options.verifiedMarketplaceRefunds !== true) {
    throw new Error("Flutterwave marketplace refunds are not verified for this account");
  }
  const bundle = createFlutterwaveHostedProvider(options);
  const scope = bundle.provider.scope;
  const currencies = new Set(options.verifiedCurrencies);
  const refundClient = createFlutterwaveRefundClient({ ...options, scope });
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
      const input = { ...value, amount: { ...value.amount } };
      if (!(await available(input.amount.currency))) {
        return { status: "not_started" as const };
      }
      return refundClient.submitOnce(input);
    },
    async inspect(value: Parameters<typeof refundClient.inspect>[0]) {
      const input = { ...value, amount: { ...value.amount } };
      if (!(await available(input.amount.currency))) {
        return { status: "unavailable" as const };
      }
      return refundClient.inspect(input);
    },
    async inspectByRequest(value: Parameters<typeof refundClient.inspectByRequest>[0]) {
      const input = {
        ...value,
        amount: { ...value.amount },
        window: { ...value.window },
      };
      if (!(await available(input.amount.currency))) {
        return { status: "unresolved" as const };
      }
      return refundClient.inspectByRequest(input);
    },
  });
}

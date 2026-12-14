import Stripe from "stripe";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

type StripeRecipientInput = {
  /** Account and recipient must already be bound to this seller by trusted onboarding. */
  scope: PaymentProviderScope;
  secretKey: string;
  recipientId: string;
  country: string;
  currency: string;
};

/** Read-only capability check; this does not prove seller ownership of the account. */
export async function inspectStripeRecipient(input: StripeRecipientInput): Promise<
  | { status: "unavailable" | "restricted" }
  | {
      status: "capability_active";
      recipientId: string;
      country: string;
      currency: string;
      checkedAt: number;
    }
> {
  const { secretKey, recipientId, country, currency } = input;
  let scope: PaymentProviderScope;
  try {
    scope = validatePaymentProviderScope(input.scope);
  } catch {
    return { status: "unavailable" };
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(secretKey)?.[1];
  if (
    !mode ||
    mode !== scope.environment ||
    !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
    !/^acct_[a-zA-Z0-9]+$/.test(recipientId) ||
    recipientId === scope.account ||
    !/^[A-Z]{2}$/.test(country) ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return { status: "unavailable" };
  }
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.id !== scope.account || platform.object !== "account") {
      return { status: "unavailable" };
    }
    const account = await stripe.v2.core.accounts.retrieve(recipientId, {
      include: ["configuration.recipient", "identity", "defaults"],
    });
    if (
      account.object !== "v2.core.account" ||
      account.id !== recipientId ||
      account.livemode !== (scope.environment === "live") ||
      account.closed !== false ||
      account.identity?.country !== country ||
      account.defaults?.currency?.toUpperCase() !== currency ||
      !account.applied_configurations?.includes("recipient")
    ) {
      return { status: "unavailable" };
    }
    const recipient = account.configuration?.recipient;
    const status = recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
    if (!recipient || !recipient.applied || !status) {
      return { status: "unavailable" };
    }
    if (status !== "active") {
      return { status: "restricted" };
    }
    return { status: "capability_active", recipientId, country, currency, checkedAt: Date.now() };
  } catch {
    return { status: "unavailable" };
  }
}

import { createHash } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

type Dashboard = "express" | "full" | "none";
type Collector = "application" | "stripe";

export type StripeRecipientOnboardingInput = {
  scope: PaymentProviderScope;
  secretKey: string;
  /** Opaque, host-verified seller identity; only its digest is sent to Stripe. */
  sellerSubject: string;
  /** Host-verified contact address required by Stripe for recipient configuration. */
  contactEmail: string;
  /** Single-use token returned by beginSellerOnboarding; only its digest is sent to Stripe. */
  challengeToken: string;
  /** Persisted UUID for this account-creation intent. Reuse only to reconcile that intent. */
  accountRequestId: string;
  /** The host's durable intent deadline; retries after expiry must be reconciled manually. */
  requestExpiresAt: number;
  country: string;
  currency: string;
  dashboard: Dashboard;
  feesCollector: Collector;
  lossesCollector: Collector;
};

export type StripeRecipientOnboardingEvidenceInput = Omit<
  StripeRecipientOnboardingInput,
  "requestExpiresAt" | "dashboard" | "feesCollector" | "lossesCollector" | "contactEmail"
> & { recipientId: string };

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validInput(input: Omit<StripeRecipientOnboardingInput, "contactEmail">) {
  let scope: PaymentProviderScope;
  try {
    scope = validatePaymentProviderScope(input.scope);
  } catch {
    return null;
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
  if (
    !mode ||
    mode !== scope.environment ||
    !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      input.accountRequestId,
    ) ||
    !Number.isSafeInteger(input.requestExpiresAt) ||
    input.requestExpiresAt <= Date.now() ||
    input.requestExpiresAt > Date.now() + 900_000 ||
    typeof input.sellerSubject !== "string" ||
    input.sellerSubject.length < 1 ||
    input.sellerSubject.length > 256 ||
    input.sellerSubject !== input.sellerSubject.trim() ||
    !/^[a-f0-9]{64}$/.test(input.challengeToken) ||
    !/^[A-Z]{2}$/.test(input.country) ||
    !/^[A-Z]{3}$/.test(input.currency) ||
    !["express", "full", "none"].includes(input.dashboard) ||
    !["application", "stripe"].includes(input.feesCollector) ||
    !["application", "stripe"].includes(input.lossesCollector) ||
    (input.lossesCollector === "application" && input.feesCollector !== "application") ||
    (input.dashboard === "express" &&
      (input.feesCollector !== "application" || input.lossesCollector !== "application")) ||
    (input.dashboard === "full" &&
      (input.feesCollector !== "stripe" || input.lossesCollector !== "stripe"))
  ) {
    return null;
  }
  return scope;
}

function stripeClient(secretKey: string) {
  return new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
}

function binding(
  input: Omit<StripeRecipientOnboardingInput, "contactEmail">,
  scope: PaymentProviderScope,
) {
  return digest([
    "tancommerce-stripe-recipient-onboarding-v1",
    scope.marketplace,
    scope.account,
    scope.environment,
    input.sellerSubject,
    input.challengeToken,
    input.accountRequestId,
    input.country,
    input.currency,
  ]);
}

function matchesRecipient(
  account: Stripe.V2.Core.Account,
  input: Omit<StripeRecipientOnboardingInput, "contactEmail">,
  scope: PaymentProviderScope,
) {
  return (
    account.object === "v2.core.account" &&
    /^acct_[a-zA-Z0-9]+$/.test(account.id) &&
    account.livemode === (scope.environment === "live") &&
    account.closed === false &&
    account.applied_configurations.length === 1 &&
    account.applied_configurations[0] === "recipient" &&
    account.identity?.country?.toUpperCase() === input.country &&
    account.defaults?.currency?.toUpperCase() === input.currency &&
    account.metadata?.tancommerce_onboarding_binding === binding(input, scope) &&
    account.configuration?.recipient?.applied !== undefined &&
    account.configuration.recipient.capabilities?.stripe_balance?.stripe_transfers !== undefined
  );
}

/**
 * Create one Stripe Accounts v2 recipient for an authorized, persisted host seller intent.
 * Unknown results must retain this request ID and remain blocked after its short retry window.
 */
export async function createStripeRecipientForOnboardingOnce(
  value: StripeRecipientOnboardingInput,
): Promise<
  | { status: "not_started" | "unknown" }
  | {
      status: "created";
      recipientId: string;
      country: string;
      currency: string;
      transferCapability: string;
    }
> {
  const input = { ...value, scope: { ...value.scope } };
  const scope = validInput(input);
  if (!scope || !z.email().max(254).safeParse(input.contactEmail).success) {
    return { status: "not_started" };
  }
  const stripe = stripeClient(input.secretKey);
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.object !== "account" || platform.id !== scope.account) {
      return { status: "not_started" };
    }
  } catch {
    return { status: "not_started" };
  }

  const requestKey = `tancommerce-recipient-${digest([
    scope.account,
    scope.environment,
    input.accountRequestId,
  ])}`;
  try {
    const created = await stripe.v2.core.accounts.create(
      {
        configuration: {
          recipient: {
            capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
          },
        },
        dashboard: input.dashboard,
        contact_email: input.contactEmail,
        defaults: {
          currency: input.currency.toLowerCase(),
          responsibilities: {
            fees_collector: input.feesCollector,
            losses_collector: input.lossesCollector,
          },
        },
        identity: { country: input.country.toLowerCase() },
        metadata: { tancommerce_onboarding_binding: binding(input, scope) },
        include: ["configuration.recipient", "identity", "defaults"],
      },
      { idempotencyKey: requestKey },
    );
    if (!/^acct_[a-zA-Z0-9]+$/.test(created.id) || created.id === scope.account) {
      return { status: "unknown" };
    }
    const account = await stripe.v2.core.accounts.retrieve(created.id, {
      include: ["configuration.recipient", "identity", "defaults"],
    });
    if (!matchesRecipient(account, input, scope)) {
      return { status: "unknown" };
    }
    const capability =
      account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers;
    if (!capability) {
      return { status: "unknown" };
    }
    return {
      status: "created",
      recipientId: account.id,
      country: input.country,
      currency: input.currency,
      transferCapability: capability.status,
    };
  } catch {
    return { status: "unknown" };
  }
}

/** Read provider-authenticated metadata binding for the host's seller completion verifier. */
export async function verifyStripeRecipientOnboardingEvidence(
  value: StripeRecipientOnboardingEvidenceInput,
): Promise<null | {
  providerAccountRef: string;
  country: string;
  currency: string;
  proofId: string;
}> {
  const input = {
    ...value,
    scope: { ...value.scope },
    accountRequestId: value.accountRequestId,
    requestExpiresAt: Date.now() + 60_000,
    dashboard: "none" as const,
    feesCollector: "stripe" as const,
    lossesCollector: "stripe" as const,
  };
  const scope = validInput(input);
  if (
    !scope ||
    !/^acct_[a-zA-Z0-9]+$/.test(value.recipientId) ||
    value.recipientId === scope.account
  ) {
    return null;
  }
  const stripe = stripeClient(input.secretKey);
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.object !== "account" || platform.id !== scope.account) {
      return null;
    }
    const account = await stripe.v2.core.accounts.retrieve(value.recipientId, {
      include: ["configuration.recipient", "identity", "defaults"],
    });
    if (!matchesRecipient(account, input, scope)) {
      return null;
    }
    return {
      providerAccountRef: account.id,
      country: input.country,
      currency: input.currency,
      proofId: `stripe-v2-recipient-${digest([scope.account, scope.environment, account.id, binding(input, scope)])}`,
    };
  } catch {
    return null;
  }
}

import { createHash } from "node:crypto";
import Stripe from "stripe";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

export type StripeOnboardingLinkInput = {
  scope: PaymentProviderScope;
  secretKey: string;
  recipientId: string;
  token: string;
  linkRequestId: string;
  returnUrl: string;
  refreshUrl: string;
  allowedOrigins: ReadonlyArray<string>;
};

/**
 * Internal only. Caller must first bind this recipient and challenge to the authenticated seller,
 * authorize the link action, and persist the request intent. A link or return redirect does not
 * prove onboarding, seller ownership, or payout eligibility. The host must authenticate the seller
 * again on return and refresh and must not log or share the single-use URL.
 */
export async function createStripeOnboardingLinkOnce(
  value: StripeOnboardingLinkInput,
): Promise<
  { status: "not_started" | "unknown" } | { status: "created"; url: string; expiresAt: number }
> {
  const input = { ...value, scope: { ...value.scope }, allowedOrigins: [...value.allowedOrigins] };
  let scope: PaymentProviderScope;
  try {
    scope = validatePaymentProviderScope(input.scope);
  } catch {
    return { status: "not_started" };
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
  if (
    !mode ||
    mode !== scope.environment ||
    !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
    !/^acct_[a-zA-Z0-9]+$/.test(input.recipientId) ||
    input.recipientId === scope.account ||
    !/^[a-f0-9]{64}$/.test(input.token) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      input.linkRequestId,
    ) ||
    input.allowedOrigins.length === 0 ||
    input.allowedOrigins.length > 20
  ) {
    return { status: "not_started" };
  }
  const origins = new Set<string>();
  for (const value of input.allowedOrigins) {
    const url = URL.parse(value);
    if (!url || url.protocol !== "https:" || url.origin !== value || url.username || url.password) {
      return { status: "not_started" };
    }
    origins.add(url.origin);
  }
  function checkedUrl(value: string) {
    const url = URL.parse(value);
    return url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      origins.has(url.origin) &&
      url.searchParams.getAll("state").length === 1 &&
      url.searchParams.get("state") === input.token
      ? url.href
      : null;
  }
  const returnUrl = checkedUrl(input.returnUrl);
  const refreshUrl = checkedUrl(input.refreshUrl);
  if (!returnUrl || !refreshUrl) {
    return { status: "not_started" };
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.object !== "account" || platform.id !== scope.account) {
      return { status: "not_started" };
    }
    const account = await stripe.v2.core.accounts.retrieve(input.recipientId);
    if (
      account.object !== "v2.core.account" ||
      account.id !== input.recipientId ||
      account.livemode !== (scope.environment === "live") ||
      account.closed !== false ||
      account.applied_configurations?.length !== 1 ||
      account.applied_configurations[0] !== "recipient"
    ) {
      return { status: "not_started" };
    }
  } catch {
    return { status: "not_started" };
  }
  try {
    const key = `stripe-onboarding-${createHash("sha256")
      .update(JSON.stringify([input.token, input.linkRequestId]))
      .digest("hex")}`;
    const link = await stripe.v2.core.accountLinks.create(
      {
        account: input.recipientId,
        use_case: {
          type: "account_onboarding",
          account_onboarding: { return_url: returnUrl, refresh_url: refreshUrl },
        },
      },
      { idempotencyKey: key },
    );
    const url = URL.parse(link.url);
    const expiresAt = Date.parse(link.expires_at);
    if (
      link.object !== "v2.core.account_link" ||
      link.account !== input.recipientId ||
      link.livemode !== (scope.environment === "live") ||
      link.use_case?.type !== "account_onboarding" ||
      link.use_case.account_onboarding?.return_url !== returnUrl ||
      link.use_case.account_onboarding?.refresh_url !== refreshUrl ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() ||
      expiresAt > Date.now() + 86_400_000 ||
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !["accounts.stripe.com", "connect.stripe.com"].includes(url.hostname)
    ) {
      return { status: "unknown" };
    }
    return { status: "created", url: url.href, expiresAt };
  } catch {
    return { status: "unknown" };
  }
}

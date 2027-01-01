import { requirePermission } from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { createStorefrontStripeBilling } from "tancommerce";
import { z } from "zod";
import { siteOrigin } from "./checkout-host.ts";
import { getShopperIdentity } from "./shopper-session.ts";
import {
  manageProviderSubscription,
  providerSubscriptionSignInUrl,
  readProviderSubscriptions,
  readPaystackSubscriptionAttention,
} from "./provider-subscriptions.server.ts";

export type StorefrontStripeBillingOptions = Parameters<typeof createStorefrontStripeBilling>[0] & {
  planLabel: string;
  /** Resolve private Stripe and billing identity only from the authenticated host account. */
  resolveCustomer: (owner: string) => Promise<{
    customerId: string;
    email: string;
    /** Server-verified two-letter billing country; never read this value from the signup form. */
    billingCountry?: string;
  } | null>;
  /** Provide the host sign-in URL and preserve the local subscription return path. */
  signInUrl?: (returnTo: string) => string;
  /** Link to the host account recovery flow with the local subscription return path. */
  accountRecoveryUrl?: (returnTo: string) => string;
};

let configured:
  | {
      billing: ReturnType<typeof createStorefrontStripeBilling>;
      planLabel: string;
      resolveCustomer: StorefrontStripeBillingOptions["resolveCustomer"];
      signInUrl?: StorefrontStripeBillingOptions["signInUrl"];
      accountRecoveryUrl?: StorefrontStripeBillingOptions["accountRecoveryUrl"];
    }
  | undefined;

export function configureStripeBilling(options?: StorefrontStripeBillingOptions) {
  configured = options
    ? {
        billing: createStorefrontStripeBilling(options),
        planLabel: options.planLabel,
        resolveCustomer: options.resolveCustomer,
        signInUrl: options.signInUrl,
        accountRecoveryUrl: options.accountRecoveryUrl,
      }
    : undefined;
}

function secureAccountUrl(value: string | undefined, base: string) {
  const url = value ? URL.parse(value, base) : null;
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

export async function subscriptionPage(
  request: Request,
  signup?: string,
  history = false,
  invoiceAfter?: string,
  subscriptionAfter?: string,
) {
  const config = configured;
  const identity = await getShopperIdentity(request);
  if (identity?.kind !== "account") {
    const search = new URLSearchParams();
    if (signup) {
      search.set("signup", signup);
      if (invoiceAfter) {
        search.set("invoiceAfter", invoiceAfter);
      }
    }
    if (history) {
      search.set("history", "true");
    }
    if (subscriptionAfter) {
      search.set("subscriptionAfter", subscriptionAfter);
    }
    const returnTo = search.size ? `/account/subscription?${search}` : "/account/subscription";
    const configuredSignIn =
      config?.signInUrl?.(returnTo) ?? providerSubscriptionSignInUrl(returnTo);
    const base = siteOrigin() ?? request.url;
    const recoveryUrl = secureAccountUrl(config?.accountRecoveryUrl?.(returnTo), base);
    return {
      kind: "sign-in" as const,
      signInUrl: secureAccountUrl(configuredSignIn, base),
      ...(recoveryUrl ? { recoveryUrl } : null),
    };
  }
  if (!siteOrigin()?.startsWith("https://")) {
    return { kind: "unavailable" as const };
  }
  const providers = await readProviderSubscriptions(identity.owner);
  if (!config) {
    return { kind: "unavailable" as const, providers };
  }
  // A recorded signup is already bound to the authenticated owner. Its status
  // remains readable if the host stops offering new Checkout sessions.
  const details = signup ? await config.billing.details(identity.owner, signup) : null;
  if (details) {
    const customer = await config.resolveCustomer(identity.owner);
    const billingInput =
      signup && customer && details.status !== "pending"
        ? { owner: identity.owner, customerId: customer.customerId, signupId: signup }
        : null;
    const [renewal, invoiceHistory, planPaymentUrl] = billingInput
      ? await Promise.all([
          config.billing.renewal(billingInput).catch(() => null),
          config.billing
            .listShopperInvoices({ ...billingInput, after: invoiceAfter })
            .catch(() => null),
          config.billing.pendingPlanPayment(billingInput).catch(() => null),
        ])
      : [null, null, null];
    return {
      kind: "subscription" as const,
      ...details,
      history,
      pauseEnabled: config.billing.pauseEnabled,
      signup,
      providers,
      portalAvailable: config.billing.portalEnabled && Boolean(customer),
      renewal,
      planOptions:
        signup && customer && renewal
          ? await config.billing
              .planOptions({
                owner: identity.owner,
                customerId: customer.customerId,
                signupId: signup,
              })
              .catch(() => [])
          : [],
      invoiceHistory,
      immediateCancellationEnabled: config.billing.immediateCancellationEnabled,
      invoiceAfter,
      planPaymentUrl,
      subscriptionAfter,
      renewalRequestId: renewal ? randomUUID() : null,
    };
  }
  const customer = await config.resolveCustomer(identity.owner);
  if (!customer) {
    return { kind: "unavailable" as const, providers };
  }
  const portalAvailable = config.billing.portalEnabled;
  const account = await config.billing
    .listShopperSubscriptions(identity.owner, customer.customerId, history, subscriptionAfter)
    .catch(() => null);
  if (
    history ||
    subscriptionAfter ||
    !account ||
    account.hasMore ||
    account.subscriptions.length > 0
  ) {
    return {
      kind: "account" as const,
      providers,
      portalAvailable,
      account,
      history,
      subscriptionAfter,
    };
  }
  return {
    kind: "signup" as const,
    planLabel: config.planLabel,
    trialDays: config.billing.trialDays,
    requestId: randomUUID(),
    portalAvailable,
    providers,
  };
}

export async function submitSubscription(request: Request) {
  const config = configured;
  const origin = siteOrigin();
  if (!origin?.startsWith("https://") || request.headers.get("origin") !== origin) {
    return new Response(null, { status: 403 });
  }
  const identity = await getShopperIdentity(request);
  if (identity?.kind !== "account") {
    return new Response(null, { status: 403 });
  }
  try {
    const body = new URLSearchParams(await request.text());
    const intent = body.get("intent");
    const url = new URL("/account/subscription", origin).href;
    if (intent === "paystack-manage" || intent === "flutterwave-cancel") {
      const location = await manageProviderSubscription(identity.owner, intent, url);
      return location
        ? new Response(null, {
            status: 303,
            headers: { location, "cache-control": "private, no-store" },
          })
        : new Response(null, { status: 403 });
    }
    if (!config) {
      return new Response(null, { status: 403 });
    }
    const customer = await config.resolveCustomer(identity.owner);
    if (!customer) {
      return new Response(null, { status: 403 });
    }
    if (intent === "stripe-pause" || intent === "stripe-resume") {
      const signup = z.uuid().safeParse(body.get("signup"));
      if (!signup.success) {
        return new Response(null, { status: 400 });
      }
      const resumeDate = body.get("resumeDate");
      const requestedDate = resumeDate ? z.iso.date().safeParse(resumeDate) : null;
      if (requestedDate && (!requestedDate.success || intent !== "stripe-pause")) {
        return new Response("Choose a future resume date.", { status: 400 });
      }
      const result = await config.billing.setCollectionPaused(
        identity.owner,
        signup.data,
        customer.customerId,
        intent === "stripe-pause",
        requestedDate?.success ? Date.parse(`${requestedDate.data}T00:00:00Z`) / 1000 : undefined,
      );
      if (result === "invalid-date") {
        return new Response("Choose a future resume date.", { status: 400 });
      }
      if (result === "forbidden") {
        return new Response(null, { status: 403 });
      }
      if (result === "unavailable") {
        return new Response("This subscription cannot be paused or resumed right now.", {
          status: 409,
          headers: { "cache-control": "private, no-store" },
        });
      }
      return new Response(null, {
        status: 303,
        headers: {
          location: `${url}?signup=${signup.data}`,
          "cache-control": "private, no-store",
        },
      });
    }
    if (intent === "portal") {
      if (!config.billing.portalEnabled) {
        return new Response(null, { status: 403 });
      }
      const signup = z.uuid().safeParse(body.get("signup"));
      const ownsSignup =
        signup.success && (await config.billing.status(identity.owner, signup.data));
      const returnTo = signup.success && ownsSignup ? `${url}?signup=${signup.data}` : url;
      const location = await config.billing.openPortal(customer.customerId, returnTo);
      return new Response(null, {
        status: 303,
        headers: { location, "cache-control": "private, no-store" },
      });
    }
    if (
      intent === "stripe-cancel" ||
      intent === "stripe-keep" ||
      intent === "stripe-change-plan" ||
      intent === "stripe-cancel-now"
    ) {
      const signup = z.uuid().safeParse(body.get("signup"));
      const requestId = z.uuid().safeParse(body.get("requestId"));
      if (!signup.success || !requestId.success) {
        return new Response(null, { status: 400 });
      }
      const rawQuantity = body.get("planQuantity");
      const quantity = rawQuantity ? Number(rawQuantity) : undefined;
      if (
        intent === "stripe-change-plan" &&
        rawQuantity &&
        (!/^\d+$/.test(rawQuantity) || !z.int().positive().safeParse(quantity).success)
      ) {
        return new Response(null, { status: 400 });
      }
      const binding = {
        owner: identity.owner,
        customerId: customer.customerId,
        signupId: signup.data,
        requestId: requestId.data,
      };
      const changed =
        intent === "stripe-change-plan"
          ? await config.billing.requestPlanChange({
              ...binding,
              priceId: body.get("priceId") ?? "",
              quantity,
            })
          : intent === "stripe-cancel-now"
            ? await config.billing.cancelImmediately(binding)
            : await config.billing.setCancellation({
                ...binding,
                cancel: intent === "stripe-cancel",
              });
      return changed
        ? new Response(null, {
            status: 303,
            headers: {
              location:
                typeof changed === "object" ? changed.invoiceUrl : `${url}?signup=${signup.data}`,
              "cache-control": "private, no-store",
            },
          })
        : new Response(null, { status: 403 });
    }
    if (intent !== null) {
      return new Response(null, { status: 400 });
    }
    const id = z.uuid().safeParse(body.get("requestId"));
    if (!id.success) {
      return new Response(null, { status: 400 });
    }
    const billingCountry = z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .optional()
      .parse(customer.billingCountry);
    const checkout = await config.billing.signup({
      customerId: customer.customerId,
      email: customer.email,
      ...(billingCountry ? { billingCountrySnapshot: billingCountry } : null),
      owner: identity.owner,
      requestId: id.data,
      successUrl: `${url}?signup=${id.data}`,
      cancelUrl: url,
    });
    return new Response(null, {
      status: 303,
      headers: { location: checkout.url, "cache-control": "private, no-store" },
    });
  } catch {
    return new Response("Subscription billing is temporarily unavailable.", { status: 503 });
  }
}

export function stripeBillingWebhook(request: Request) {
  return configured?.billing.webhook(request) ?? new Response(null, { status: 503 });
}

/** Call only from a host-controlled scheduler; do not mount as a public route. */
export async function processStripeBillingReminderJob(
  input: { now?: number; limit?: number } = {},
) {
  if (!configured) {
    return { sent: 0, retried: 0, skipped: 0, unavailable: "not_configured" as const };
  }
  return configured.billing.processDueRenewalReminders(input);
}

async function staffBillingSession(
  request: Request,
  permission: "content.read" | "content.publish" = "content.read",
) {
  try {
    const session = await requirePermission(permission, request);
    if (
      !session.user ||
      (!session.isAdmin && session.role !== "editor") ||
      session.agent ||
      session.scope?.apiKeyId ||
      session.scope?.collections
    ) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

async function stripeReport() {
  if (!configured) {
    return { kind: "unconfigured" as const };
  }
  try {
    const [report, pastDue] = await Promise.all([
      configured.billing.recurringRevenue(),
      configured.billing.pastDueSubscriptions().catch(() => null),
    ]);
    return { kind: "report" as const, report, pastDue };
  } catch {
    return { kind: "unavailable" as const };
  }
}

export async function stripeRecurringRevenue(request: Request) {
  if (!(await staffBillingSession(request))) {
    return { kind: "forbidden" as const };
  }
  const [stripe, paystack] = await Promise.all([
    stripeReport(),
    readPaystackSubscriptionAttention(),
  ]);
  return { ...stripe, ...(paystack === undefined ? null : { paystack }) };
}

export async function stripeStaffSubscriptions(
  request: Request,
  input: Parameters<ReturnType<typeof createStorefrontStripeBilling>["listStaffSubscriptions"]>[0],
) {
  if (!(await staffBillingSession(request))) {
    return { kind: "forbidden" as const };
  }
  if (!configured) {
    return { kind: "unconfigured" as const };
  }
  try {
    return { kind: "list" as const, list: await configured.billing.listStaffSubscriptions(input) };
  } catch {
    return { kind: "unavailable" as const };
  }
}

async function staffBillingWriter(request: Request) {
  const origin = siteOrigin();
  if (request.method !== "POST" || !origin || request.headers.get("origin") !== origin) {
    return null;
  }
  return staffBillingSession(request, "content.publish");
}

export async function stripeStaffCancellation(
  request: Request,
  input: { signupId: string; requestId: string; cancel: boolean },
) {
  const session = await staffBillingWriter(request);
  if (!session?.user) {
    return "forbidden";
  }
  try {
    return (await configured?.billing.setStaffCancellation({ ...input, actor: session.user.id }))
      ? "updated"
      : "unavailable";
  } catch {
    return "unavailable";
  }
}

export async function stripeStaffCollection(
  request: Request,
  input: { signupId: string; requestId: string; paused: boolean },
) {
  const session = await staffBillingWriter(request);
  if (!session?.user) {
    return "forbidden";
  }
  try {
    return (
      (await configured?.billing.setStaffCollectionPaused({ ...input, actor: session.user.id })) ??
      "unavailable"
    );
  } catch {
    return "unavailable";
  }
}

export async function stripeStaffImmediateCancellation(
  request: Request,
  input: { signupId: string; requestId: string },
) {
  const session = await staffBillingWriter(request);
  if (!session?.user) {
    return "forbidden";
  }
  try {
    return (await configured?.billing.cancelStaffSubscriptionImmediately({
      ...input,
      actor: session.user.id,
    }))
      ? "updated"
      : "unavailable";
  } catch {
    return "unavailable";
  }
}

export async function stripeStaffCoolingOffNotice(
  request: Request,
  input: { signupId: string; requestId: string },
) {
  const session = await staffBillingWriter(request);
  if (!session?.user) {
    return { status: "forbidden" as const };
  }
  try {
    return (
      (await configured?.billing.sendManualCoolingOffNotice({
        ...input,
        actor: session.user.id,
      })) ?? { status: "unavailable" as const, reason: "stripe_billing_unconfigured" as const }
    );
  } catch {
    return { status: "unavailable" as const, reason: "provider_or_storage_error" as const };
  }
}

export async function stripeStaffInvoices(
  request: Request,
  input: { signupId: string; after?: string },
) {
  if (!(await staffBillingSession(request))) {
    return null;
  }
  try {
    return (await configured?.billing.listStaffInvoices(input)) ?? null;
  } catch {
    return null;
  }
}

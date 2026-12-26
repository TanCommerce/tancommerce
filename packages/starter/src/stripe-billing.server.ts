import { randomUUID } from "node:crypto";
import { createStorefrontStripeBilling } from "tancommerce";
import { z } from "zod";
import { siteOrigin } from "./checkout-host.ts";
import { getShopperIdentity } from "./shopper-session.ts";

export type StorefrontStripeBillingOptions = Parameters<typeof createStorefrontStripeBilling>[0] & {
  planLabel: string;
  /** Return the Stripe customer and verified billing email belonging to this host account. */
  resolveCustomer: (owner: string) => Promise<{ customerId: string; email: string } | null>;
};

let configured:
  | {
      billing: ReturnType<typeof createStorefrontStripeBilling>;
      planLabel: string;
      resolveCustomer: StorefrontStripeBillingOptions["resolveCustomer"];
    }
  | undefined;

export function configureStripeBilling(options?: StorefrontStripeBillingOptions) {
  configured = options
    ? {
        billing: createStorefrontStripeBilling(options),
        planLabel: options.planLabel,
        resolveCustomer: options.resolveCustomer,
      }
    : undefined;
}

export async function subscriptionPage(request: Request) {
  const config = configured;
  const identity = await getShopperIdentity(request);
  if (!config || !siteOrigin()?.startsWith("https://") || identity?.kind !== "account") {
    return null;
  }
  const customer = await config.resolveCustomer(identity.owner);
  if (!customer) {
    return null;
  }
  const signup = z.uuid().safeParse(new URL(request.url).searchParams.get("signup"));
  const status = signup.success ? await config.billing.status(identity.owner, signup.data) : null;
  return { planLabel: config.planLabel, requestId: randomUUID(), status };
}

export async function submitSubscription(request: Request) {
  const config = configured;
  const origin = siteOrigin();
  if (!config || !origin?.startsWith("https://") || request.headers.get("origin") !== origin) {
    return new Response(null, { status: 403 });
  }
  const identity = await getShopperIdentity(request);
  if (identity?.kind !== "account") {
    return new Response(null, { status: 403 });
  }
  try {
    const body = new URLSearchParams(await request.text());
    const id = z.uuid().safeParse(body.get("requestId"));
    if (!id.success) {
      return new Response(null, { status: 400 });
    }
    const customer = await config.resolveCustomer(identity.owner);
    if (!customer) {
      return new Response(null, { status: 403 });
    }
    const url = new URL("/account/subscription", origin).href;
    const checkout = await config.billing.signup({
      ...customer,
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
    return new Response("Subscription checkout is temporarily unavailable.", { status: 503 });
  }
}

export function stripeBillingWebhook(request: Request) {
  return configured?.billing.webhook(request) ?? new Response(null, { status: 503 });
}

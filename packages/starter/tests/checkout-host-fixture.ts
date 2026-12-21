import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore, commitDocument, systemContext } from "@tanstack/cms-core/server";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import { z } from "zod";
import { createScopedPaymentProviderRegistry } from "tancommerce/payment-provider";
import type { WebhookVerifyInput } from "tancommerce/payment-provider";
import type {
  ProviderCheckoutOptions,
  ProviderPaymentWebhookOptions,
  TanCommerceOptions,
} from "tancommerce";
import { addToCart, cmsCheckoutRequest } from "../src/checkout-host.ts";
import { authorizeStarterOfflinePayments, createStorefrontCms } from "../src/checkout-server.ts";
import {
  starterOrderAdministration,
  starterPaymentExceptions,
} from "../src/order-administration.server.ts";

export const origin = "https://store.example.test";
export const context = systemContext("inspect checkout through the starter CMS host");
const providerScope = {
  marketplace: "starter-test",
  account: "private-merchant-account",
  environment: "test",
} as const;
const providerRegistry = createScopedPaymentProviderRegistry();
export const providerInitialize = vi.fn(async () => ({
  provider: "fixture-provider",
  url: "https://pay.example.test",
}));
providerRegistry.register(providerScope, {
  id: "fixture-provider",
  label: "Fixture payment",
  scope: providerScope,
  capabilities: { hostedCheckout: true },
  checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
  initHostedCheckout: providerInitialize,
  verifyWebhook: async () => null,
});
const providerCheckout: ProviderCheckoutOptions = {
  registry: providerRegistry,
  scope: providerScope,
  providerId: "fixture-provider",
  requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
  successUrl: "https://store.example.test/checkout/result",
  cancelUrl: "https://store.example.test/checkout/result",
  verify: async () => ({ status: "unresolved" }),
};
const webhookScope = {
  marketplace: "starter-test",
  account: "private-paystack-account",
  environment: "test",
} as const;
const webhookRegistry = createScopedPaymentProviderRegistry();
export const providerWebhookVerifier = vi.fn(async (_input: WebhookVerifyInput) => null);
webhookRegistry.register(webhookScope, {
  id: "paystack",
  label: "Paystack",
  scope: webhookScope,
  capabilities: {},
  verifyWebhook: providerWebhookVerifier,
});
const providerWebhook: ProviderPaymentWebhookOptions = {
  registry: webhookRegistry,
  scope: webhookScope,
  providerId: "paystack",
  signatureHeaderName: "x-paystack-signature",
  secret: "fixture-webhook-secret",
  eventTypes: ["charge.success"],
  verify: async () => ({ status: "unresolved" }),
};
export const providerConnectionCheck = vi.fn(async () => ({ status: "authenticated" as const }));
type ResolveCheckoutAdjustments = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]
>;
type ResolveCheckoutCouponPricing = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveCouponPricing"]
>;
type ResolveStripeCustomerId = NonNullable<
  NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveStripeCustomerId"]
>;
type ShopperAddressBook = NonNullable<TanCommerceOptions["shopperAddresses"]>;
type ResolveShopperOwner = NonNullable<TanCommerceOptions["resolveCartOwner"]>;
let checkoutAdjustmentsResolver: ResolveCheckoutAdjustments | undefined;
let checkoutCouponPricingResolver: ResolveCheckoutCouponPricing | undefined;
let stripeCustomerResolver: ResolveStripeCustomerId | undefined;
let shopperOwnerResolver: ResolveShopperOwner | undefined;
let shopperAddressBookResolver: ShopperAddressBook | undefined;
const shopperAddressRecords = new Map<string, Awaited<ReturnType<ShopperAddressBook["read"]>>>();
const shopperAddresses: ShopperAddressBook = {
  read(input) {
    if (!shopperAddressBookResolver) {
      throw new Error("Address storage is unavailable");
    }
    return shopperAddressBookResolver.read(input);
  },
  save(input) {
    if (!shopperAddressBookResolver) {
      throw new Error("Address storage is unavailable");
    }
    return shopperAddressBookResolver.save(input);
  },
};
let dataDir: string | undefined;

export function setCheckoutAdjustmentsResolver(resolver?: ResolveCheckoutAdjustments) {
  checkoutAdjustmentsResolver = resolver;
}

export function setCheckoutCouponPricingResolver(resolver?: ResolveCheckoutCouponPricing) {
  checkoutCouponPricingResolver = resolver;
}

export function setStripeCustomerResolver(resolver?: ResolveStripeCustomerId) {
  stripeCustomerResolver = resolver;
}

export function setShopperOwnerResolver(resolver?: ResolveShopperOwner) {
  shopperOwnerResolver = resolver;
}

export function setShopperAddressBookResolver(resolver?: ShopperAddressBook) {
  shopperAddressBookResolver = resolver;
}

beforeEach(async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  vi.stubEnv("TANCOMMERCE_SHOPPER_SECRET", "testing-only-storefront-cookie-signing-key");
  checkoutAdjustmentsResolver = undefined;
  checkoutCouponPricingResolver = undefined;
  stripeCustomerResolver = undefined;
  shopperOwnerResolver = undefined;
  shopperAddressRecords.clear();
  shopperAddressBookResolver = {
    read: ({ owner }) => shopperAddressRecords.get(owner) ?? { billing: null, shipping: null },
    save: ({ owner, kind, address }) => {
      const current = shopperAddressRecords.get(owner) ?? { billing: null, shipping: null };
      shopperAddressRecords.set(owner, { ...current, [kind]: address });
    },
  };
  providerInitialize.mockClear();
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-starter-checkout-"));
  createStorefrontCms({
    dataDir,
    roles: { recovery: [] },
    resolveShopperOwner: (request) => shopperOwnerResolver?.(request) ?? null,
    shopperAddresses,
    authorizeCheckoutRecovery: (session) => session.user?.id === "granted",
    offlinePayments: { authorize: authorizeStarterOfflinePayments },
    providerCheckout,
    resolveCheckoutAdjustments: (input) =>
      checkoutAdjustmentsResolver
        ? checkoutAdjustmentsResolver(input)
        : { shipping: 0, discount: 0, tax: 0 },
    resolveCheckoutCouponPricing: (input) =>
      checkoutCouponPricingResolver
        ? checkoutCouponPricingResolver(input)
        : {
            lineSubtotals: input.items.map(({ variantId, lineSubtotal }) => ({
              variantId,
              lineSubtotal,
            })),
            version: "fixture-unadjusted-price-basis",
          },
    resolveStripeCustomerId: (input) => stripeCustomerResolver?.(input) ?? null,
    providerConnectionChecks: {
      checks: [
        {
          providerId: "fixture-provider",
          label: "Fixture payment",
          checkConnection: providerConnectionCheck,
        },
      ],
      authorize: ({ session, providerId }) =>
        session.user?.id === "granted" && providerId === "fixture-provider",
    },
    providerWebhooks: { paystack: providerWebhook },
    orderAdministration: starterOrderAdministration,
    paymentException: starterPaymentExceptions,
    auth: {
      getUser: ({ request }) => {
        const cookie = request?.headers.get("cookie");
        if (
          cookie !== "test-staff=admin" &&
          cookie !== "test-staff=editor" &&
          cookie !== "test-staff=viewer" &&
          cookie !== "test-staff=granted"
        ) {
          return null;
        }
        return {
          id: cookie.slice("test-staff=".length),
          name: "Staff",
          email: "staff@example.test",
          role:
            cookie === "test-staff=admin"
              ? "admin"
              : cookie === "test-staff=granted"
                ? "recovery"
                : cookie === "test-staff=viewer"
                  ? "viewer"
                  : "editor",
        };
      },
    },
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 2300,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
}, 30_000);

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

export function cmsOperation(
  name: string,
  input: Parameters<typeof cmsCheckoutRequest>[2],
  cookie: string,
  method: "GET" | "POST" = "GET",
) {
  const headers = { origin, cookie };
  return cmsCheckoutRequest(new Request(origin + "/checkout", { headers }), name, input, method);
}

export async function createCart() {
  const added = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(added.status).toBe(303);
  expect(added.headers.get("location")).toBe("/checkout");
  return z.string().parse(added.headers.get("set-cookie")).split(";")[0];
}

export async function confirmCart(cookie: string) {
  const quoted = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const { result } = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await quoted.json());
  const confirmed = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: result.version, requestId: randomUUID() },
    cookie,
    "POST",
  );
  expect(confirmed.status).toBe(200);
  return z.object({ result: z.object({ id: z.string() }) }).parse(await confirmed.json()).result.id;
}

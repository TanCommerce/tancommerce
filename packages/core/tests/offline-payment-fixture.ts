import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import type { InferDoc } from "@tanstack/cms-core/definition";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import type {
  OfflinePaymentStaffAuthorizationInput,
  ProviderCheckoutOptions,
} from "../src/index.ts";
import type { productVariantCollection } from "../src/collections/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import type { HostedCheckoutInput } from "../src/payment-provider/types.ts";
import { z } from "zod";

export const owner = "shopper:offline-owner";
export const otherShopper = "shopper:offline-other";
export const zeroShopper = "shopper:offline-zero";
export const admin = "staff:offline-admin";
export const deniedStaff = "staff:offline-denied";
export const origin = "https://offline-store.example.test";
export const shopperIdentity = { guestToken: undefined as string | undefined };

const shopperOwners = new Map([
  [owner, "shopper:owner"],
  [otherShopper, "shopper:other"],
  [zeroShopper, "shopper:zero"],
]);
const accountByToken = new Map([
  [
    admin,
    { id: "offline-admin", name: "Offline Admin", email: "admin@example.test", role: "admin" },
  ],
  [
    deniedStaff,
    { id: "offline-denied", name: "Denied Staff", email: "denied@example.test", role: "editor" },
  ],
]);

export const providerInitialize = vi.fn(async (_input: HostedCheckoutInput) => ({
  provider: "fixture",
  url: "https://payments.example.test/session",
  sessionId: "offline-fixture-session",
}));
export const providerVerify = vi.fn(
  async (input: Parameters<ProviderCheckoutOptions["verify"]>[0]) => ({
    status: "verified_paid" as const,
    reference: input.reference,
    paymentId: "offline-fixture-payment",
    amount: { ...input.amount },
  }),
);
export const offlineStaffAuthorization = vi.fn(
  async ({ session }: OfflinePaymentStaffAuthorizationInput) =>
    session.user?.id === "offline-admin",
);

const providerScope = {
  marketplace: "offline-test",
  account: "fixture-account",
  environment: "test",
} as const;
const providerRegistry = createScopedPaymentProviderRegistry();
providerRegistry.register(providerScope, {
  id: "offline-fixture",
  label: "Offline fixture provider",
  scope: providerScope,
  capabilities: { hostedCheckout: true },
  checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
  initHostedCheckout: providerInitialize,
  verifyWebhook: async () => null,
});

const providerCheckout: ProviderCheckoutOptions = {
  registry: providerRegistry,
  scope: providerScope,
  providerId: "offline-fixture",
  requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
  successUrl: `${origin}/checkout/result`,
  cancelUrl: `${origin}/checkout`,
  verify: providerVerify,
};

let dataDir: string | undefined;

function token(request?: Request) {
  return request?.headers.get("cookie")?.match(/^offline-session=([\w:-]+)$/)?.[1];
}

export function operation(
  name: string,
  args: {
    token?: string;
    input?: object;
    method?: "GET" | "POST";
    requestOrigin?: string;
  } = {},
) {
  const { token: sessionToken, input, method = "GET", requestOrigin = origin } = args;
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  const headers = new Headers();
  if (sessionToken) {
    headers.set("cookie", `offline-session=${sessionToken}`);
  }
  if (method === "POST") {
    headers.set("origin", requestOrigin);
    headers.set("content-type", "application/json");
  } else if (input) {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      body: method === "POST" ? JSON.stringify(input ?? {}) : undefined,
    }),
  );
}

export function writeVariant(
  id: string,
  overrides: Partial<InferDoc<typeof productVariantCollection>> = {},
) {
  return commitDocument("product_variant", id, {
    product: "offline-product",
    currency: "USD",
    priceCents: 2500,
    inventory: 5,
    isActive: true,
    published: true,
    sku: id.toUpperCase(),
    ...overrides,
  });
}

export function setItem(tokenValue: string, variantId: string, quantity: number) {
  return operation("tancommerceSetCartItem", {
    token: tokenValue,
    method: "POST",
    input: { variantId, quantity },
  });
}

export function setDestination(tokenValue: string, country = "US") {
  return operation("tancommerceSetCheckoutDestination", {
    token: tokenValue,
    method: "POST",
    input: { destination: { country } },
  });
}

export function setShippingMethod(tokenValue: string, shippingMethodId: string) {
  return operation("tancommerceSetCheckoutShippingMethod", {
    token: tokenValue,
    method: "POST",
    input: { shippingMethodId },
  });
}

export async function confirmShopper(
  tokenValue: string,
  customerEmail?: string,
  customerNote?: string,
) {
  const quoteResponse = await operation("tancommerceGetCheckoutQuote", { token: tokenValue });
  const quote = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await quoteResponse.json());
  const confirmedResponse = await operation("tancommerceConfirmCheckout", {
    token: tokenValue,
    method: "POST",
    input: {
      quoteVersion: quote.result.version,
      requestId: randomUUID(),
      ...(customerEmail ? { customerEmail } : null),
      ...(customerNote ? { customerNote } : null),
    },
  });
  return z
    .object({ result: z.object({ id: z.string(), status: z.string() }) })
    .parse(await confirmedResponse.json()).result;
}

beforeEach(async () => {
  shopperIdentity.guestToken = undefined;
  providerInitialize.mockReset().mockResolvedValue({
    provider: "fixture",
    url: "https://payments.example.test/session",
    sessionId: "offline-fixture-session",
  });
  providerVerify.mockClear();
  offlineStaffAuthorization.mockClear();
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-offline-test-"));
  const plugin = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [plugin] }), {
    blockTypes: [],
    logger: { warn: vi.fn(), error: vi.fn() },
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition: plugin,
        resolveCartOwner: (request) => shopperOwners.get(token(request) ?? "") ?? null,
        resolveShopperKind: (request) =>
          shopperIdentity.guestToken && token(request) === shopperIdentity.guestToken
            ? "guest"
            : "account",
        providerCheckout,
        offlinePayments: { authorize: offlineStaffAuthorization },
      }),
    ],
    storage: process.env.TANCOMMERCE_TEST_POSTGRES_URL
      ? createPostgresStorage({
          connectionString: process.env.TANCOMMERCE_TEST_POSTGRES_URL,
          prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        })
      : createPgliteStorage,
    dataDir,
    auth: {
      cookieName: "offline-session",
      getUser: ({ request }) => accountByToken.get(token(request) ?? "") ?? null,
    },
  });
  await commitDocument("product", "offline-product", {
    title: "Offline test product",
    published: true,
  });
  await writeVariant("offline-variant");
}, 30_000);

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

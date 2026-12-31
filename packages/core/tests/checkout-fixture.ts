import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { OrderAdministrationConfig } from "../src/types.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, systemContext } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import Stripe from "stripe";
import type { Mock } from "vite-plus/test";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import { z } from "zod";
import {
  createTancommerceDefinition,
  handleStripeCheckoutWebhook,
  tancommerce,
} from "../src/index.ts";
import type {
  CheckoutAdjustmentResolution,
  MarketplaceFulfillmentConfig,
  MarketplaceRefundConfig,
  MarketplaceOnboardingConfig,
  StripeWebhookOptions,
  ProviderCheckoutOptions,
  StripeCheckoutOptions,
  StripeMarketplaceOptions,
} from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import type { HostedCheckoutInput } from "../src/payment-provider/types.ts";

type AdjustedFeeGrant = Parameters<
  NonNullable<OrderAdministrationConfig["authorizeAdjustedTaxedFeesMigration"]>
>[0];

function verifyAdjustedFeeGrant(grant: AdjustedFeeGrant) {
  return (
    grant.session.user?.id === "staff" &&
    grant.sourceKey === "woo-test" &&
    grant.account === null &&
    grant.placedAt === "2026-12-01T12:00:00.000Z" &&
    grant.currency === "USD" &&
    isDeepStrictEqual(grant.items, [{ variantId: "sand", quantity: 2, unitAmount: 1200 }]) &&
    isDeepStrictEqual(grant.shipping, {
      methodId: "flat_rate",
      methodTitle: "Standard",
      instanceId: "3",
      amount: 500,
    }) &&
    isDeepStrictEqual(grant.discount, {
      code: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      lineDiscounts: [{ variantId: "sand", amount: 240 }],
    }) &&
    isDeepStrictEqual(grant.tax, {
      lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 216 }] }],
      shipping: { taxClass: "", taxes: [{ rateId: "rate-1", amount: 50 }] },
    }) &&
    isDeepStrictEqual(grant.taxedFees, {
      fees: [
        {
          id: "42",
          name: "Handling",
          amount: 300,
          taxClass: "fee",
          taxes: [{ rateId: "rate-1", amount: 33 }],
        },
      ],
      lines: [{ variantId: "sand", taxClass: "" }],
    })
  );
}

/** Opt into the single-store withdrawal fixture before the test suite starts. */
export const withdrawalFixture = { enabled: false };
export const stripeRefundFixture = { enabled: false };
export const checkoutReportOrders = new Set<string>();

export const owner = randomUUID();
export const otherShopper = randomUUID();
export const posFixture = {
  enabled: false,
  cashCurrency: "USD" as string | null,
  limitedGrants: false,
  customAmounts: false,
  couponIdentity: false,
  couponIdentityRevision: false,
  customPolicyVersion: "v1",
  jointFeeTax: "none" as "none" | "valid" | "invalid",
};
export const guest = randomUUID();
export const staff = randomUUID();
export const editor = randomUUID();
export const grantedStaff = randomUUID();
export const viewer = randomUUID();
const sessions = new Map<string, string>([
  [owner, "shopper:first"],
  [otherShopper, "shopper:second"],
  [guest, "guest:first"],
]);
export const origin = "https://store.example.test";
export const recovery = { origin, lookupKey: "testing-".repeat(5) };
export const context = systemContext("inspect the persisted cart in the integration test");
export const variant = {
  product: "mug",
  currency: "USD",
  priceCents: 2300,
  inventory: 4,
  isActive: true,
  published: true,
};
let dataDir: string | undefined;
export const noAdjustments = { shipping: 0, discount: 0, tax: 0 };
let adjustments: CheckoutAdjustmentResolution | null;
export const stripeCheckoutConfig: StripeCheckoutOptions = {
  successUrl: origin + "/checkout/result",
  cancelUrl: origin + "/checkout",
  resolveAdjustments: (input) => resolveAdjustment(input),
  resolveStripeCustomerId: (input) => resolveStripeCustomerId(input),
};
export const resolveAdjustment = vi.fn(
  async (_input: Parameters<NonNullable<StripeCheckoutOptions["resolveAdjustments"]>>[0]) =>
    adjustments,
);
export const resolveStripeCustomerId = vi.fn(
  async (
    _input: Parameters<NonNullable<StripeCheckoutOptions["resolveStripeCustomerId"]>>[0],
  ): Promise<string | null> => null,
);
export const validationExtensions: Array<{
  id: string;
  validate: (input: {
    stage: "cart" | "checkout";
    items: ReadonlyArray<{ variantId: string; quantity: number }>;
  }) => Promise<{ version: string; issues: Array<{ code: string; message: string }> }>;
}> = [];
export const warn: Mock<(message: string, ...details: Array<unknown>) => void> = vi.fn();
export const providerInitialize = vi.fn(async (_input: HostedCheckoutInput) => ({
  provider: "fixture",
  url: "https://checkout.example/session",
  sessionId: "session-1",
}));
export const providerVerify = vi.fn(
  async (
    input: Parameters<ProviderCheckoutOptions["verify"]>[0],
  ): ReturnType<ProviderCheckoutOptions["verify"]> => ({
    status: "verified_paid",
    reference: input.reference,
    paymentId: "payment-123",
    amount: { ...input.amount },
  }),
);
const providerScope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const providerRegistry = createScopedPaymentProviderRegistry();
providerRegistry.register(providerScope, {
  id: "fixture",
  label: "Fixture",
  scope: providerScope,
  capabilities: { hostedCheckout: true },
  checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
  initHostedCheckout: providerInitialize,
  verifyWebhook: async () => null,
});
export const providerCheckoutConfig: ProviderCheckoutOptions = {
  registry: providerRegistry,
  scope: providerScope,
  providerId: "fixture",
  requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
  successUrl: "https://shop.example/return",
  cancelUrl: "https://shop.example/cancel",
  verify: providerVerify,
};
export const marketplaceShippingGrant = vi.fn(() => false);
export const shippingBook = vi.fn(
  async (_reference: string) => null as { reference: string; status: string } | null,
);
export const shippingLookup = vi.fn(
  async (_reference: string) => null as { reference: string; status: string } | null,
);
export const errors: typeof warn = vi.fn();
export const refundGrant = vi.fn(
  async (_input: Parameters<MarketplaceRefundConfig["authorize"]>[0]) => false,
);
export const onboardingInvitationRecipient = vi.fn(
  async (): Promise<{ sellerSubject: string; email: string } | null> => null,
);
export const sellerApplicationFixture = {
  enabled: false,
  emailNotifications: false,
  payoutCountries: undefined as ReadonlyArray<string> | undefined,
  discoverCountries: vi.fn<() => Promise<ReadonlyArray<string>>>(),
  discoveryEnabled: false,
  review: vi.fn(() => false),
};
export const onboardingGrant = vi.fn(
  async (
    _input: Parameters<MarketplaceOnboardingConfig["authorizeAndResolve"]>[0],
  ): ReturnType<MarketplaceOnboardingConfig["authorizeAndResolve"]> => null,
);
export const onboardingVerifier = vi.fn(
  async (
    _input: Parameters<MarketplaceOnboardingConfig["verify"]>[0],
  ): ReturnType<MarketplaceOnboardingConfig["verify"]> => null,
);
export const fulfillmentGrant = vi.fn(
  async (_input: Parameters<MarketplaceFulfillmentConfig["authorize"]>[0]) => false,
);
export const fulfillmentEvidence = vi.fn(
  async (
    _input: Parameters<MarketplaceFulfillmentConfig["resolveEvidence"]>[0],
  ): Promise<null | {
    evidenceRevision: string;
    units: Array<{ lineId: string; quantity: number }>;
  }> => null,
);
export const stripeMarketplaceSubjects = vi.fn(
  async (
    _input: Parameters<StripeMarketplaceOptions["resolveSellerSubjects"]>[0],
  ): ReturnType<StripeMarketplaceOptions["resolveSellerSubjects"]> => [],
);

function session(request?: Request) {
  return request?.headers.get("cookie")?.match(/^test-session=([\w-]+)$/)?.[1];
}

export function op(
  name: string,
  args: {
    token?: string;
    input?: object;
    method?: "GET" | "POST";
    mode?: "live" | "edit";
    requestOrigin?: string;
  } = {},
) {
  const { token, input, method = "GET", mode, requestOrigin = origin } = args;
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  const headers = new Headers();
  if (token) {
    headers.set("cookie", `test-session=${token}`);
  }
  if (mode) {
    headers.set("x-cms-read-mode", mode);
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

export function setItem(token: string | undefined, variantId: string, quantity: number) {
  return op("tancommerceSetCartItem", { token, method: "POST", input: { variantId, quantity } });
}

const quoteVersionSchema = z.object({ result: z.object({ version: z.hash("sha256") }) });
export const confirmedCheckoutSchema = z.object({
  result: z.object({ id: z.string(), expiresAt: z.iso.datetime() }),
});

export function quoteVersion(body: unknown) {
  return quoteVersionSchema.parse(body).result.version;
}

export async function getQuoteVersion(token: string) {
  const response = await op("tancommerceGetCheckoutQuote", { token });
  expect(response.status).toBe(200);
  return quoteVersion(await response.json());
}

export function confirm(
  token: string | undefined,
  version: string,
  requestId: string,
  customerEmail?: string,
) {
  return op("tancommerceConfirmCheckout", {
    token,
    method: "POST",
    input: { quoteVersion: version, requestId, ...(customerEmail ? { customerEmail } : null) },
  });
}

export function start(token: string | undefined, checkoutId: string) {
  return op("tancommerceStartCheckout", { token, method: "POST", input: { checkoutId } });
}

export function checkoutStatus(token: string | undefined, checkoutId: string) {
  return op("tancommerceGetCheckoutStatus", { token, input: { checkoutId } });
}

export async function confirmShopper(token: string, customerNote?: string) {
  const response = await op("tancommerceConfirmCheckout", {
    token,
    method: "POST",
    input: {
      quoteVersion: await getQuoteVersion(token),
      requestId: randomUUID(),
      ...(customerNote ? { customerNote } : null),
    },
  });
  expect(response.status).toBe(200);
  return confirmedCheckoutSchema.parse(await response.json()).result;
}

function stripeSessionFixture(id: string, form: URLSearchParams) {
  return {
    id,
    mode: form.get("mode"),
    ui_mode: form.get("ui_mode"),
    client_secret: form.get("ui_mode") === "elements" ? id + "_secret_fixture" : null,
    status: "open",
    livemode: false,
    expires_at: Number(form.get("expires_at")),
    amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
    currency: form.get("line_items[0][price_data][currency]"),
    metadata: { checkoutAttemptId: form.get("metadata[checkoutAttemptId]") },
    payment_method_types: [form.get("allowed_payment_method_types[0]") ?? "card"],
    customer: form.get("customer"),
    transferGroup: form.get("payment_intent_data[transfer_group]"),
    url: form.get("ui_mode") === "elements" ? null : "https://checkout.stripe.com/c/pay/" + id,
  };
}

type StripeFixtureSettings = {
  account: string;
  recipientStatus?: "active" | "restricted";
  loseResponse: boolean;
  expiration?: "timeout" | "paid";
  customerEmail?: string | null;
  beforeCreateResponse?: (session: ReturnType<typeof stripeSessionFixture>) => Promise<void>;
  beforeRetrieveSession?: () => Promise<void>;
  fixedSessionId?: string;
};

type StripeFixture = {
  created: Map<string, ReturnType<typeof stripeSessionFixture>>;
  creates: Array<{ key: string; form: URLSearchParams }>;
  retrieved: Array<string>;
  expirations: Array<string>;
  settings: StripeFixtureSettings;
  fetchStripe: Mock<(input: URL | Request | string, init?: RequestInit) => Promise<Response>>;
  capture: (
    session: ReturnType<typeof stripeSessionFixture>,
    overrides?: {
      amount_received?: number;
      status?: string;
      currency?: string;
      transfer_group?: string | null;
    },
  ) => void;
};
export function stripeFixture(): StripeFixture {
  const created = new Map<string, ReturnType<typeof stripeSessionFixture>>();
  const creates: Array<{ key: string; form: URLSearchParams }> = [];
  const expirations: Array<string> = [];
  const retrieved: Array<string> = [];
  const captures = new Map<
    string,
    {
      id: string;
      status: string;
      amount_received?: number;
      currency: string;
      livemode: boolean;
      transfer_group: string | null;
    }
  >();
  const settings: StripeFixtureSettings = { account: "acct_fixture", loseResponse: false };
  const fetchStripe = vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe("https://api.stripe.com");
    expect(request.headers.get("authorization")).toBe("Bearer sk_test_fixture");
    if (url.pathname === "/v1/account" && request.method === "GET") {
      return Response.json({ id: settings.account, object: "account" });
    }
    if (url.pathname.startsWith("/v2/core/accounts/") && request.method === "GET") {
      return Response.json({
        id: url.pathname.split("/").at(-1),
        object: "v2.core.account",
        livemode: false,
        closed: false,
        applied_configurations: ["recipient"],
        identity: { country: "US" },
        defaults: { currency: "usd" },
        configuration: {
          recipient: {
            applied: true,
            capabilities: {
              stripe_balance: {
                stripe_transfers: { status: settings.recipientStatus ?? "active" },
              },
            },
          },
        },
      });
    }
    if (url.pathname === "/v1/checkout/sessions" && request.method === "GET") {
      return Response.json({ has_more: false, data: [] });
    }
    if (url.pathname === "/v1/checkout/sessions" && request.method === "POST") {
      const key = z.string().min(1).parse(request.headers.get("idempotency-key"));
      const form = new URLSearchParams(await request.text());
      creates.push({ key, form });
      let session = created.get(key);
      if (!session) {
        session = stripeSessionFixture(
          settings.fixedSessionId ?? "cs_test_" + (created.size + 1),
          form,
        );
        created.set(key, session);
      }
      if (settings.loseResponse) {
        return Response.json(
          { error: { message: "Response lost" } },
          {
            status: 502,
            headers: { "stripe-should-retry": "false" },
          },
        );
      }
      await settings.beforeCreateResponse?.(session);
      return Response.json(session);
    }
    if (url.pathname.endsWith("/expire") && request.method === "POST") {
      const id = url.pathname.split("/").at(-2);
      const session = [...created.values()].find((entry) => entry.id === id);
      if (session) {
        expirations.push(session.id);
        if (settings.expiration === "paid") {
          capture(session);
        }
        if (settings.expiration) {
          return Response.json(
            { error: { message: "Expiry unavailable" } },
            { status: 502, headers: { "stripe-should-retry": "false" } },
          );
        }
        session.status = "expired";
        return Response.json({ ...session, payment_status: "unpaid", payment_intent: null });
      }
    }
    if (url.pathname.startsWith("/v1/checkout/sessions/") && request.method === "GET") {
      const id = url.pathname.split("/").at(-1);
      const session = [...created.values()].find((entry) => entry.id === id);
      if (session && id) {
        await settings.beforeRetrieveSession?.();
        retrieved.push(id);
        const capture = captures.get(id);
        return Response.json({
          ...session,
          payment_status: capture ? "paid" : "unpaid",
          payment_intent: capture?.id ?? null,
          customer_details: {
            email:
              settings.customerEmail === undefined
                ? "shopper@example.test"
                : settings.customerEmail,
          },
        });
      }
    }
    if (url.pathname.startsWith("/v1/payment_intents/") && request.method === "GET") {
      const id = url.pathname.split("/").at(-1);
      const capture = [...captures.values()].find((entry) => entry.id === id);
      return capture
        ? Response.json({ ...capture, object: "payment_intent" })
        : Response.json({ error: { message: "Intent missing" } }, { status: 404 });
    }
    throw new Error("Unexpected Stripe request");
  });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubGlobal("fetch", fetchStripe);
  function capture(
    session: ReturnType<typeof stripeSessionFixture>,
    overrides?: {
      amount_received?: number;
      status?: string;
      currency?: string;
      transfer_group?: string | null;
    },
  ) {
    captures.set(session.id, {
      id: "pi_" + session.id,
      status: "succeeded",
      amount_received: session.amount_total,
      currency: session.currency ?? "usd",
      livemode: false,
      transfer_group: session.transferGroup,
      ...overrides,
    });
  }
  return { created, creates, retrieved, settings, fetchStripe, capture, expirations };
}

export const webhookSecret = "whsec_fixture";

export function webhook(body: string, signedBody = body, options?: StripeWebhookOptions) {
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: signedBody,
    secret: webhookSecret,
  });
  return handleStripeCheckoutWebhook(
    new Request(origin + "/api/stripe/webhook", {
      method: "POST",
      body,
      headers: { "stripe-signature": signature },
    }),
    options,
  );
}

export function checkoutEvent(
  id: string,
  checkout: ReturnType<typeof stripeSessionFixture>,
  type = "checkout.session.completed",
  paid = true,
) {
  return JSON.stringify(
    {
      id,
      type,
      livemode: false,
      data: {
        object: {
          ...checkout,
          object: "checkout.session",
          payment_status: paid ? "paid" : "unpaid",
          payment_intent: paid ? "pi_" + checkout.id : null,
        },
      },
    },
    null,
    2,
  );
}

export function writeVariant(
  id: string,
  overrides: Partial<typeof variant> & {
    costOverrideEnabled?: boolean;
    costCents?: number;
    trackInventory?: boolean;
    backorders?: "inherit" | "no" | "notify" | "allow";
    stockStatus?: "in_stock" | "out_of_stock" | "on_backorder";
    lowStockAmountOverrideEnabled?: boolean;
    lowStockAmount?: number;
    shippingClass?: string;
    salePriceEnabled?: boolean;
    salePriceCents?: string;
    saleStartsOn?: string;
    saleEndsOn?: string;
  } = {},
) {
  return commitDocument("product_variant", id, { ...variant, sku: id.toUpperCase(), ...overrides });
}

export const disputeRecipients =
  vi.fn<(input: { storeId: string; orderId: string }) => Array<string>>();

export const renewalDisputeRecipients =
  vi.fn<
    (input: {
      stripeAccountId: string;
      livemode: boolean;
      subscriptionId: string;
      invoiceId: string;
    }) => Array<string>
  >();

export const signupDisputeRecipients =
  vi.fn<
    (input: {
      stripeAccountId: string;
      livemode: boolean;
      subscriptionId: string;
      invoiceId: string;
    }) => Array<string>
  >();

export const marketplaceDisputeRecipients =
  vi.fn<
    (input: {
      storeId: string;
      marketplaceId: string;
      stripeAccountId: string;
      livemode: boolean;
      orderId: string;
    }) => Array<string>
  >();

beforeEach(async () => {
  checkoutReportOrders.clear();
  renewalDisputeRecipients.mockReset().mockReturnValue([]);
  signupDisputeRecipients.mockReset().mockReturnValue([]);
  marketplaceDisputeRecipients.mockReset().mockReturnValue([]);
  disputeRecipients.mockReset().mockReturnValue([]);
  marketplaceShippingGrant.mockReset().mockReturnValue(false);
  shippingBook.mockReset();
  shippingLookup.mockReset();
  adjustments = noAdjustments;
  delete stripeCheckoutConfig.stripeTax;
  stripeCheckoutConfig.resolveAdjustments = (input) => resolveAdjustment(input);
  stripeCheckoutConfig.resolveStripeCustomerId = (input) => resolveStripeCustomerId(input);
  resolveAdjustment.mockReset().mockImplementation(async () => adjustments);
  resolveStripeCustomerId.mockReset().mockResolvedValue(null);
  validationExtensions.length = 0;
  warn.mockClear();
  errors.mockClear();
  providerInitialize.mockReset().mockResolvedValue({
    provider: "fixture",
    url: "https://checkout.example/session",
    sessionId: "session-1",
  });
  providerVerify.mockReset().mockImplementation(async (input) => ({
    status: "verified_paid",
    reference: input.reference,
    paymentId: "payment-123",
    amount: { ...input.amount },
  }));
  refundGrant.mockReset().mockResolvedValue(false);
  onboardingInvitationRecipient.mockReset().mockResolvedValue(null);
  onboardingGrant.mockReset().mockResolvedValue(null);
  sellerApplicationFixture.review.mockReset().mockReturnValue(false);
  sellerApplicationFixture.discoverCountries.mockReset().mockResolvedValue(["US", "GB"]);
  onboardingVerifier.mockReset().mockResolvedValue(null);
  fulfillmentGrant.mockReset().mockResolvedValue(false);
  fulfillmentEvidence.mockReset().mockResolvedValue(null);
  stripeMarketplaceSubjects.mockReset().mockResolvedValue([]);
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-cart-test-"));
  const plugin = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [plugin] }), {
    blockTypes: [],
    logger: { warn, error: errors },
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition: plugin,
        validationExtensions,
        stripeDisputeAlert: {
          resolveRecipients: disputeRecipients,
          resolveRenewalRecipients: renewalDisputeRecipients,
          resolveSignupRecipients: signupDisputeRecipients,
          resolveMarketplaceRecipients: marketplaceDisputeRecipients,
        },
        resolveCartOwner(request) {
          return sessions.get(session(request) ?? "") ?? null;
        },
        saveForLater: true,
        shopperLists: true,
        resolveShopperKind: (request) => (session(request) === guest ? "guest" : "account"),
        authorizeCheckoutRecovery: (session) => session.user?.id === "grantedStaff",
        authorizeGlobalMarketplaceRecovery: (session) =>
          session.isAdmin || session.user?.id === "grantedStaff",
        marketplaceRefund: { authorize: refundGrant },
        orderRefunds: posFixture.enabled
          ? {
              authorize: async ({ session, transaction, orderId, action }) => {
                const order = await transaction.getDocument("order", orderId);
                return (
                  session.user?.id === "staff" &&
                  action === "record_pos_cash" &&
                  order?.doc.posLocationId === "store-us" &&
                  order.doc.posStoreId === "tancommerce"
                );
              },
            }
          : stripeRefundFixture.enabled
            ? {
                authorize: ({ session, action }) =>
                  session.user?.id === "staff" && action === "request_stripe",
              }
            : undefined,
        marketplaceSellerApplications: sellerApplicationFixture.enabled
          ? {
              marketplaceId: "market-a",
              origin,
              payoutCountries: sellerApplicationFixture.payoutCountries,
              resolvePayoutCountries: sellerApplicationFixture.discoveryEnabled
                ? sellerApplicationFixture.discoverCountries
                : undefined,
              ...(sellerApplicationFixture.emailNotifications ? { emailNotifications: {} } : null),
              resolveApplicant: ({ request }) => {
                const token = session(request);
                if (token === owner) {
                  return {
                    sellerSubject: "seller-subject-a",
                    verifiedEmail: "seller-a@example.test",
                  };
                }
                if (token === otherShopper) {
                  return {
                    sellerSubject: "seller-subject-b",
                    verifiedEmail: "seller-b@example.test",
                  };
                }
                return null;
              },
              authorizeStaff: sellerApplicationFixture.review,
            }
          : undefined,
        marketplaceOnboarding: {
          ...(sellerApplicationFixture.enabled
            ? { requireApprovedSellerApplication: true as const }
            : null),
          authorizeAndResolve: onboardingGrant,
          verify: onboardingVerifier,
          invitation: {
            sellerPortalUrl: origin + "/seller",
            resolveRecipient: onboardingInvitationRecipient,
          },
        },
        stripePayoutEmail: {
          marketplaceId: "market-test",
          resolveRecipient: async ({ sellerId }) =>
            sellerId === "seller-test"
              ? { email: "seller@example.test", sellerSubject: "seller-subject" }
              : null,
        },
        stripeMarketplace:
          withdrawalFixture.enabled || posFixture.enabled
            ? undefined
            : {
                scope: { marketplace: "market-a", account: "acct_platform", environment: "test" },
                resolveSellerSubjects: stripeMarketplaceSubjects,
                recoveryScheduled: true,
              },
        orderShipping: {
          authorizeMarketplace: marketplaceShippingGrant,
          authorize: ({ request }) => session(request) === staff,
          resolvePackage: ({ packageId }) => ({
            carrier: packageId === "relay" ? "chowdeck-relay" : "fez-delivery",
            book: shippingBook,
            reconcile: shippingLookup,
            track: shippingLookup,
          }),
        },
        abandonedCart: { origin, delayMinutes: 1 },
        orderAdministration: {
          authorizeMigration: async ({ session, sourceKey, variantIds }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            variantIds.every((id) => id === "sand" || id === "slate"),
          authorizeAccountMigration: async ({ session, sourceKey, variantIds, account }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account.sourceCustomerId === 7 &&
            account.targetCustomerId === "customer-7" &&
            account.shopperOwner === "shopper:first" &&
            variantIds.every((id) => id === "sand" || id === "slate"),
          authorizeAdjustedTaxedFeesMigration: verifyAdjustedFeeGrant,
          authorizePaidUntaxedFeeRefundMigration: async ({
            session,
            sourceKey,
            account,
            items,
            payment,
            fees,
            shipping,
            refund,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            isDeepStrictEqual(items, [{ variantId: "sand", quantity: 2, unitAmount: 1200 }]) &&
            payment.reference === "pi_test_1" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            isDeepStrictEqual(fees, [{ id: "42", name: "Handling", amount: 300 }]) &&
            (!shipping ||
              isDeepStrictEqual(shipping, {
                methodId: "flat_rate",
                methodTitle: "Standard",
                instanceId: "3",
                amount: 500,
              })) &&
            refund.sourceRefundId === 11 &&
            refund.reference === "re_test_1" &&
            refund.evidenceRef === "refund-verified-1" &&
            refund.amount === 600,
          authorizePaidTaxedFeeRefundMigration: async (grant) =>
            verifyAdjustedFeeGrant(grant) &&
            grant.payment.reference === "pi_test_1" &&
            grant.payment.sourceTransactionId === "ch_test_1" &&
            grant.payment.evidenceRef === "verified-1" &&
            grant.refund.sourceRefundId === 11 &&
            grant.refund.reference === "re_test_1" &&
            grant.refund.evidenceRef === "refund-verified-1" &&
            grant.refund.amount === 600,
          authorizePaidAdjustedTaxedFeesMigration: async (grant) =>
            verifyAdjustedFeeGrant(grant) &&
            grant.payment.reference === "pi_test_1" &&
            grant.payment.sourceTransactionId === "ch_test_1" &&
            grant.payment.evidenceRef === "verified-1",
          authorizeTaxedFeesMigration: async ({
            session,
            sourceKey,
            account,
            items,
            taxedFees,
            placedAt,
            currency,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            taxedFees.lines.length === 1 &&
            taxedFees.lines[0].variantId === "sand" &&
            taxedFees.lines[0].taxClass === "" &&
            taxedFees.fees.length === 1 &&
            taxedFees.fees[0].id === "42" &&
            taxedFees.fees[0].name === "Handling" &&
            taxedFees.fees[0].amount === 300 &&
            taxedFees.fees[0].taxClass === "fee" &&
            taxedFees.fees[0].taxes.length === 1 &&
            taxedFees.fees[0].taxes[0].rateId === "rate-1" &&
            taxedFees.fees[0].taxes[0].amount === 30,
          authorizePaidTaxedFeesMigration: async ({
            session,
            sourceKey,
            account,
            items,
            payment,
            taxedFees,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.reference === "pi_test_1" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            taxedFees.lines.length === 1 &&
            taxedFees.lines[0].variantId === "sand" &&
            taxedFees.lines[0].taxClass === "" &&
            taxedFees.fees.length === 1 &&
            taxedFees.fees[0].id === "42" &&
            taxedFees.fees[0].name === "Handling" &&
            taxedFees.fees[0].amount === 300 &&
            taxedFees.fees[0].taxClass === "fee" &&
            taxedFees.fees[0].taxes.length === 1 &&
            taxedFees.fees[0].taxes[0].rateId === "rate-1" &&
            taxedFees.fees[0].taxes[0].amount === 30,
          authorizeShippingFeesMigration: async ({
            session,
            sourceKey,
            account,
            items,
            placedAt,
            currency,
            fees,
            shipping,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            fees.length === 1 &&
            fees[0].id === "42" &&
            fees[0].name === "Handling" &&
            fees[0].amount === 300 &&
            shipping.methodId === "flat_rate" &&
            shipping.methodTitle === "Standard" &&
            shipping.instanceId === "3" &&
            shipping.amount === 500,
          authorizePaidShippingFeesMigration: async ({
            session,
            sourceKey,
            account,
            items,
            payment,
            fees,
            shipping,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.reference === "pi_test_1" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            fees.length === 1 &&
            fees[0].id === "42" &&
            fees[0].name === "Handling" &&
            fees[0].amount === 300 &&
            shipping.methodId === "flat_rate" &&
            shipping.methodTitle === "Standard" &&
            shipping.instanceId === "3" &&
            shipping.amount === 500,
          authorizeFeesMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            fees,
            items,
            placedAt,
            currency,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            fees.length === 1 &&
            fees[0].id === "42" &&
            fees[0].name === "Handling" &&
            fees[0].amount === 300,
          authorizePaidFeesMigration: async ({
            session,
            sourceKey,
            account,
            items,
            payment,
            fees,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.reference === "pi_test_1" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            fees.length === 1 &&
            fees[0].id === "42" &&
            fees[0].name === "Handling" &&
            fees[0].amount === 300,
          authorizeShippingAdjustedMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            shipping,
            discount,
            tax,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            shipping.methodId === "flat_rate" &&
            shipping.methodTitle === "Standard" &&
            shipping.instanceId === "3" &&
            shipping.amount === 500 &&
            Boolean(discount || tax) &&
            (!discount ||
              (discount.code === "SAVE10" &&
                discount.discountType === "percent" &&
                discount.ruleRevision === 3 &&
                discount.lineDiscounts.length === 1 &&
                discount.lineDiscounts[0].variantId === "sand" &&
                discount.lineDiscounts[0].amount === 240)) &&
            (!tax ||
              (tax.lines.length === 1 &&
                tax.lines[0].variantId === "sand" &&
                tax.lines[0].taxClass === "" &&
                (tax.shipping
                  ? tax.shipping.taxClass === "" &&
                    tax.shipping.taxes.length === 1 &&
                    tax.shipping.taxes[0].rateId === "rate-1" &&
                    tax.shipping.taxes[0].amount === 50 &&
                    (tax.lines[0].taxes.length === 0 ||
                      (tax.lines[0].taxes.length === 1 &&
                        tax.lines[0].taxes[0].rateId === "rate-1" &&
                        tax.lines[0].taxes[0].amount === (discount ? 216 : 240)))
                  : tax.lines[0].taxes.length === 1 &&
                    tax.lines[0].taxes[0].rateId === "rate-1" &&
                    tax.lines[0].taxes[0].amount === (discount ? 216 : 240)))),
          authorizeShippingMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            shipping,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            shipping.methodId === "flat_rate" &&
            variantIds.every((id) => id === "sand" || id === "slate"),
          authorizePaidMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            payment,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.every((id) => id === "sand" || id === "slate") &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.reference === "pi_test_1" &&
            payment.sourceMethod === "stripe" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1",
          authorizePaidRefundMigration: async ({
            session,
            sourceKey,
            sourceOrderId,
            variantIds,
            account,
            payment,
            refund,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            account === null &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            ((sourceOrderId === 10 &&
              payment.reference === "pi_test_1" &&
              payment.sourceTransactionId === "ch_test_1") ||
              (sourceOrderId === 12 &&
                payment.reference === "pi_test_2" &&
                payment.sourceTransactionId === "ch_test_2")) &&
            payment.sourceMethod === "stripe" &&
            payment.evidenceRef === "verified-1" &&
            refund.sourceRefundId === 11 &&
            refund.reference === "re_test_1" &&
            refund.evidenceRef === "refund-verified-1" &&
            (refund.amount === 600 || refund.amount === 2400),
          authorizePaidShippingRefundMigration: async ({
            session,
            sourceKey,
            sourceOrderId,
            variantIds,
            account,
            payment,
            refund,
            shipping,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            ((sourceOrderId === 10 &&
              payment.reference === "pi_test_1" &&
              payment.sourceTransactionId === "ch_test_1") ||
              (sourceOrderId === 12 &&
                payment.reference === "pi_test_2" &&
                payment.sourceTransactionId === "ch_test_2")) &&
            account === null &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.evidenceRef === "verified-1" &&
            payment.capturedAmount === 2900 &&
            shipping.methodId === "flat_rate" &&
            shipping.methodTitle === "Flat rate" &&
            shipping.instanceId === "1" &&
            shipping.amount === 500 &&
            refund.sourceRefundId === 11 &&
            refund.reference === "re_test_1" &&
            refund.evidenceRef === "refund-verified-1" &&
            (refund.amount === 600 || refund.amount === 2900),
          authorizePaidShippingAdjustedMigration: async ({
            session,
            sourceKey,
            sourceOrderId,
            account,
            items,
            payment,
            shipping,
            discount,
            tax,
            refund,
            placedAt,
            currency,
            customerEmail,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            ((sourceOrderId === 10 &&
              payment.reference === "pi_test_1" &&
              payment.sourceTransactionId === "ch_test_1") ||
              (sourceOrderId === 12 &&
                payment.reference === "pi_test_2" &&
                payment.sourceTransactionId === "ch_test_2")) &&
            account === null &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].variantId === "sand" &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.sourceMethod === "stripe" &&
            payment.evidenceRef === "verified-1" &&
            shipping.methodId === "flat_rate" &&
            shipping.methodTitle === "Flat rate" &&
            shipping.instanceId === "1" &&
            shipping.amount === 500 &&
            Boolean(tax || discount) &&
            (!tax ||
              (tax.lines.length === 1 &&
                tax.lines[0].variantId === "sand" &&
                tax.lines[0].taxClass === "" &&
                (tax.shipping
                  ? tax.shipping.taxClass === "" &&
                    tax.shipping.taxes.length === 1 &&
                    tax.shipping.taxes[0].rateId === "rate-1" &&
                    tax.shipping.taxes[0].amount === 50 &&
                    (tax.lines[0].taxes.length === 0 ||
                      (tax.lines[0].taxes.length === 1 &&
                        tax.lines[0].taxes[0].rateId === "rate-1" &&
                        tax.lines[0].taxes[0].amount === (discount ? 216 : 240)))
                  : tax.lines[0].taxes.length === 1 &&
                    tax.lines[0].taxes[0].rateId === "rate-1" &&
                    tax.lines[0].taxes[0].amount === (discount ? 216 : 240)))) &&
            (!discount ||
              (discount.code === "SAVE10" &&
                discount.discountType === "percent" &&
                discount.ruleRevision === 3 &&
                discount.lineDiscounts.length === 1 &&
                discount.lineDiscounts[0].variantId === "sand" &&
                discount.lineDiscounts[0].amount === 240)) &&
            payment.capturedAmount ===
              (tax?.shipping
                ? discount
                  ? tax.lines[0].taxes.length
                    ? 2926
                    : 2710
                  : tax.lines[0].taxes.length
                    ? 3190
                    : 2950
                : tax
                  ? discount
                    ? 2876
                    : 3140
                  : 2660) &&
            (!refund ||
              (refund.sourceRefundId === 11 &&
                refund.reference === "re_test_1" &&
                refund.evidenceRef === "refund-verified-1" &&
                (refund.amount === 600 || refund.amount === payment.capturedAmount))),
          authorizePaidAdjustedRefundMigration: async ({
            session,
            sourceKey,
            sourceOrderId,
            variantIds,
            account,
            payment,
            refund,
            tax,
            discount,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            ((sourceOrderId === 10 &&
              payment.reference === "pi_test_1" &&
              payment.sourceTransactionId === "ch_test_1") ||
              (sourceOrderId === 12 &&
                payment.reference === "pi_test_2" &&
                payment.sourceTransactionId === "ch_test_2")) &&
            account === null &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.evidenceRef === "verified-1" &&
            refund.sourceRefundId === 11 &&
            refund.reference === "re_test_1" &&
            refund.evidenceRef === "refund-verified-1" &&
            (refund.amount === 600 || refund.amount === payment.capturedAmount) &&
            (tax !== undefined || discount !== undefined) &&
            (!tax ||
              (tax.lines.length === 1 &&
                tax.lines[0].variantId === "sand" &&
                tax.lines[0].taxClass === "" &&
                tax.lines[0].taxes.length === 1 &&
                tax.lines[0].taxes[0].rateId === "rate-1" &&
                tax.lines[0].taxes[0].amount === (discount ? 216 : 240))) &&
            (!discount ||
              (discount.code === "SAVE10" &&
                discount.discountType === "percent" &&
                discount.ruleRevision === 3 &&
                discount.lineDiscounts.length === 1 &&
                discount.lineDiscounts[0].variantId === "sand" &&
                discount.lineDiscounts[0].amount === 240)) &&
            payment.capturedAmount === (tax ? (discount ? 2376 : 2640) : 2160),
          authorizePaidDiscountMigration: async ({
            session,
            sourceKey,
            variantIds,
            payment,
            discount,
            placedAt,
            currency,
            customerEmail,
            items,
            account,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.reference === "pi_test_1" &&
            payment.sourceMethod === "stripe" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            discount.code === "SAVE10" &&
            discount.discountType === "percent" &&
            discount.ruleRevision === 3 &&
            discount.lineDiscounts.length === 1 &&
            discount.lineDiscounts[0].variantId === "sand" &&
            discount.lineDiscounts[0].amount === 240,
          authorizePaidDiscountTaxMigration: async ({
            session,
            sourceKey,
            variantIds,
            payment,
            discount,
            tax,
            placedAt,
            currency,
            customerEmail,
            items,
            account,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.reference === "pi_test_1" &&
            payment.sourceMethod === "stripe" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            discount.code === "SAVE10" &&
            discount.discountType === "percent" &&
            discount.ruleRevision === 3 &&
            discount.lineDiscounts.length === 1 &&
            discount.lineDiscounts[0].variantId === "sand" &&
            discount.lineDiscounts[0].amount === 240 &&
            tax.lines.length === 1 &&
            tax.lines[0].taxClass === "" &&
            tax.lines[0].taxes.length === 1 &&
            tax.lines[0].taxes[0].rateId === "rate-1" &&
            tax.lines[0].taxes[0].amount === 216,
          authorizePaidTaxMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            payment,
            tax,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.reference === "pi_test_1" &&
            payment.sourceMethod === "stripe" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            tax.lines.every(
              (line) =>
                line.taxClass === "" && line.taxes.every((entry) => entry.rateId === "rate-1"),
            ),
          authorizePaidShippingMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            payment,
            shipping,
            placedAt,
            currency,
            customerEmail,
            items,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.length === 1 &&
            variantIds[0] === "sand" &&
            placedAt === "2026-12-01T12:00:00.000Z" &&
            currency === "USD" &&
            customerEmail === "guest@example.test" &&
            items.length === 1 &&
            items[0].quantity === 2 &&
            items[0].unitAmount === 1200 &&
            payment.provider === "stripe" &&
            payment.reference === "pi_test_1" &&
            payment.sourceMethod === "stripe" &&
            payment.sourceTransactionId === "ch_test_1" &&
            payment.evidenceRef === "verified-1" &&
            shipping.methodId === "flat_rate" &&
            shipping.instanceId === "1" &&
            shipping.amount === 500,
          authorizeTaxMigration: async ({ session, sourceKey, variantIds, account, tax }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.every((id) => id === "sand" || id === "slate") &&
            tax.lines.every(
              (line) =>
                line.taxClass === "" && line.taxes.every((entry) => entry.rateId === "rate-1"),
            ),
          authorizeDiscountMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            discount,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.every((id) => id === "sand" || id === "slate") &&
            discount.code === "SAVE10" &&
            discount.discountType === "percent" &&
            discount.ruleRevision === 3,
          authorizeDiscountTaxMigration: async ({
            session,
            sourceKey,
            variantIds,
            account,
            discount,
            tax,
          }) =>
            session.user?.id === "staff" &&
            sourceKey === "woo-test" &&
            (!account ||
              (account.sourceCustomerId === 7 &&
                account.targetCustomerId === "customer-7" &&
                account.shopperOwner === "shopper:first")) &&
            variantIds.every((id) => id === "sand" || id === "slate") &&
            discount.code === "SAVE10" &&
            discount.discountType === "percent" &&
            discount.ruleRevision === 3 &&
            tax.lines.every(
              (line) =>
                line.taxClass === "" && line.taxes.every((entry) => entry.rateId === "rate-1"),
            ),
          listAuthorizedOrders: async () => ({
            orderIds: [...checkoutReportOrders],
            nextCursor: null,
          }),
          authorize: async ({ session }) => session.user?.id === "staff",
        },
        providerCheckout: providerCheckoutConfig,
        marketplaceFulfillment: {
          authorize: fulfillmentGrant,
          resolveEvidence: fulfillmentEvidence,
        },
        guestOrderRecovery: recovery,
        orderWithdrawal: withdrawalFixture.enabled
          ? {
              origin,
              merchantEmails: ["merchant@example.test"],
              admit: async ({ email }) => email !== "blocked@example.test",
              authorizeReview: async ({ session }) => session.user?.id === "staff",
            }
          : undefined,
        stockNotifications: {
          urlForToken: (token, _storeId, action) =>
            `https://store.example.test/stock-notifications?action=${action}#${token}`,
          admit: async () => true,
        },
        reviewRequests: {
          urlForToken: (token) => `${origin}/review-order#${token}`,
        },
        pointOfSale: posFixture.enabled
          ? {
              authorizeStaff: posFixture.limitedGrants
                ? ({ session, action, locationId }) =>
                    session.user?.id === "staff" ||
                    (session.user?.id === "viewer" &&
                      ["catalog", "capabilities", "quote"].includes(action) &&
                      (locationId === undefined || locationId === "store-us"))
                : undefined,
              resolveLocation: ({ session, locationId }) =>
                (session.user?.id === "staff" ||
                  (posFixture.limitedGrants && session.user?.id === "viewer")) &&
                locationId === "store-us"
                  ? { country: "US", city: "New York" }
                  : null,
              resolveCashCurrency: () => posFixture.cashCurrency,
              resolveCouponShopper: posFixture.couponIdentity
                ? ({ reference, locationId }) =>
                    locationId !== "store-us"
                      ? null
                      : reference === "verified-first"
                        ? {
                            owner: posFixture.couponIdentityRevision
                              ? "shopper:second"
                              : "shopper:first",
                            billingEmail: "first@example.test",
                          }
                        : reference === "verified-second"
                          ? { owner: "shopper:second", billingEmail: "second@example.test" }
                          : null
                : undefined,
              resolveCustomAmounts: posFixture.customAmounts
                ? ({ charges, hostFees }) => ({
                    ...(posFixture.jointFeeTax !== "none" &&
                    hostFees?.some(({ taxable }) => taxable)
                      ? {
                          hostFeeTaxes: hostFees
                            .filter(({ taxable }) => taxable)
                            .map((fee) => ({
                              id: fee.id,
                              taxes: [
                                {
                                  rateId:
                                    posFixture.jointFeeTax === "invalid" ? "wrong-rate" : "pos-vat",
                                  amount: 0,
                                },
                              ],
                            })),
                        }
                      : null),
                    charges: charges.map(({ amount, taxable }) => ({
                      taxClass: taxable ? "" : null,
                      taxes: taxable
                        ? [
                            {
                              rateId: "pos-vat",
                              amount:
                                posFixture.jointFeeTax !== "none" &&
                                hostFees?.some(({ taxable }) => taxable)
                                  ? 1
                                  : Math.round(amount / 10),
                            },
                          ]
                        : [],
                    })),
                    version: posFixture.customPolicyVersion,
                  })
                : undefined,
              resolveAdjustments: (input) => resolveAdjustment(input),
            }
          : undefined,
        stripeCheckout: stripeCheckoutConfig,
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
      getUser: ({ request }) =>
        session(request) === staff
          ? { id: "staff", name: "Editor", email: "editor@example.test", role: "admin" }
          : session(request) === viewer
            ? { id: "viewer", name: "Viewer", email: "viewer@example.test", role: "viewer" }
            : session(request) === editor || session(request) === grantedStaff
              ? {
                  id: session(request) === editor ? "editor" : "grantedStaff",
                  name: "Editor",
                  email: "editor@example.test",
                  role: "editor",
                }
              : null,
    },
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product", "draft-mug", { title: "Draft mug", published: false });
  await writeVariant("sand");
  await writeVariant("slate");
  await writeVariant("eur", { currency: "EUR" });
  await writeVariant("draft", { published: false });
  await writeVariant("draft-parent", { product: "draft-mug" });
}, 30_000);

afterEach(async () => {
  delete stripeCheckoutConfig.paymentElement;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

export function setAdjustments(value: CheckoutAdjustmentResolution | null) {
  adjustments = value;
}

export function setCheckoutAdjustmentResolverEnabled(enabled: boolean) {
  if (enabled) {
    stripeCheckoutConfig.resolveAdjustments = (input) => resolveAdjustment(input);
  } else {
    delete stripeCheckoutConfig.resolveAdjustments;
  }
}

export function setStripeCheckoutTax(config: StripeCheckoutOptions["stripeTax"]) {
  stripeCheckoutConfig.stripeTax = config;
}

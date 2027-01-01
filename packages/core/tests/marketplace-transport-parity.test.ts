import { createHash } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient, CmsApiError } from "@tanstack/cms-client";
import { defineCms } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getAs,
  listAs,
  publicContext,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { createTancommerceDefinition } from "../src/plugin/definition.ts";
import { createTancommerceRuntime } from "../src/plugin/runtime.ts";
import { tancommerce } from "../src/index.ts";
import type { TanCommerceOptions } from "../src/types.ts";
import { appendMarketplaceAudit } from "../src/marketplace-audit.ts";
import { createMarketplaceAllocation } from "../src/marketplace-allocation.ts";
import { getStripeSellerPayoutRecipient } from "../src/marketplace-onboarding.ts";
import { getCheckoutStorage } from "../src/checkout-store.ts";
import {
  marketplaceAuditCollection,
  marketplaceAuditHoldCollection,
  marketplaceDisputeCollection,
  marketplaceRefundDispatchCollection,
  marketplaceRefundLedgerCollection,
  marketplaceFulfillmentLedgerCollection,
  productVariantCollection,
} from "../src/collections/index.ts";

const origin = "https://marketplace.example.test";
const checkoutId = `checkout-${"a".repeat(64)}`;
const auditId = `audit-${"b".repeat(64)}`;
const disputeId = `dispute-${"c".repeat(64)}`;
const requestId = "00000000-0000-4000-8000-000000000001";
const deny = vi.fn(async () => false);

const setupBundle = {
  formatVersion: 1,
  settings: {
    profile: { name: "Test store" },
    taxPolicy: {
      calculationBasedOn: "shipping",
      shopTaxAddress: null,
      priceBasis: "exclusive",
      rounding: "line",
      taxDisplayShop: "exclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "itemized",
      priceDisplaySuffix: "",
    },
    sellingCountries: { mode: "all", countries: [] },
    currencyPresentation: {
      position: "left",
      decimalSeparator: ".",
      groupSeparator: ",",
      fractionDigits: 2,
    },
    visibility: { mode: "public", scope: "commerce" },
    guestCheckoutEnabled: true,
    requirePaymentSelection: false,
    checkoutPrivacyNotice: "",
    weekStartsOn: 1,
    timeZone: "UTC",
    weightUnit: "lbs",
    dimensionUnit: "cm",
  },
};

const shippingSetupBundle = { formatVersion: 1, namespace: "test-shop", zones: [], methods: [] };

const inputByName = {
  tancommerceExportStoreSetup: {},
  tancommercePreviewStoreSetupImport: { bundle: setupBundle },
  tancommerceImportStoreSetup: {
    bundle: setupBundle,
    targetRevision: "0".repeat(64),
    previewToken: "0".repeat(64),
  },
  tancommerceExportShippingSetup: { namespace: "test-shop" },
  tancommercePreviewShippingSetupImport: { bundle: shippingSetupBundle, classMappings: [] },
  tancommerceImportShippingSetup: {
    bundle: shippingSetupBundle,
    classMappings: [],
    previewToken: "0".repeat(64),
  },
  tancommerceGetCart: {},
  tancommerceSetCartCurrency: { currency: "EUR" },
  tancommerceSetCartItem: { variantId: "sku-a", quantity: 1 },
  tancommerceAddGroupedCartItems: {
    groupId: "group-missing",
    selections: [{ variantId: "sku-a", quantity: 1 }],
  },
  tancommerceSetCheckoutDestination: { destination: { country: "US", region: "CA" } },
  tancommerceSetCheckoutBillingDestination: { destination: { country: "CA", region: "ON" } },
  tancommerceSetCheckoutShippingMethod: { shippingMethodId: "standard" },
  tancommerceApplyCoupon: { code: "SAVE10" },
  tancommerceRemoveCoupon: {},
  tancommerceGetCheckoutQuote: {},
  tancommerceGetCheckoutPaymentSelection: {},
  tancommerceGetPaymentSelectionSettings: {},
  tancommerceSavePaymentSelectionSettings: { requireSelection: true, expectedVersion: "0" },
  tancommerceConfirmCheckout: { quoteVersion: "a".repeat(64), requestId },
  tancommerceStartCheckout: { checkoutId },
  tancommerceSubmitProductReview: { productId: "mug", rating: 5, body: "Would buy again." },
  tancommerceGetCheckoutStatus: { checkoutId },
  tancommerceListMyOrders: { limit: 10 },
  tancommerceGetMyOrder: { orderId: checkoutId },
  tancommerceGetMyAddresses: {},
  tancommerceListMyShippingAddresses: {},
  tancommerceSaveMyShippingAddress: {
    address: {
      firstName: "Alex",
      lastName: "Example",
      address1: "1 Market Road",
      city: "Lagos",
      country: "NG",
    },
  },
  tancommerceDeleteMyShippingAddress: { id: requestId },
  tancommerceSetDefaultShippingAddress: { id: requestId },
  tancommerceUseMyShippingAddress: { id: requestId },
  tancommerceGetMyProductLists: {},
  tancommerceSaveMyProductList: { name: "Favorites", productIds: [] },
  tancommerceAddSavedProductToCart: { listId: requestId, productId: "product" },
  tancommerceAddSavedProductsToCart: { listId: requestId, productIds: ["product"] },
  tancommerceAddSavedSelectionsToCart: {
    listId: requestId,
    selections: [{ productId: "product" }],
  },
  tancommerceSetMySavedProductSelection: {
    listId: requestId,
    productId: "product",
    attributeTermIds: ["term"],
  },
  tancommerceRenameMyProductList: { id: requestId, name: "Favorites" },
  tancommerceDeleteMyProductList: { id: requestId },
  tancommerceExportMyCommerceDataPage: { limit: 25 },
  tancommerceSaveMyAddress: {
    kind: "billing",
    address: {
      firstName: "Alex",
      lastName: "Example",
      address1: "1 Market Road",
      city: "Lagos",
      country: "NG",
    },
  },
  tancommerceListMyOrderNotes: { orderId: checkoutId },
  tancommerceListMyDownloads: { orderId: checkoutId },
  tancommerceListMyDownloadLibrary: {},
  tancommerceCancelCheckout: { checkoutId },
  tancommerceListCheckoutRecovery: { kind: "payment" },
  tancommerceRetryPaymentConfirmation: { confirmationId: "confirmation-missing" },
  tancommerceRetryFulfillment: { orderId: "order-missing" },
  tancommerceListPaymentProviders: { checkoutId },
  tancommerceStartProviderCheckout: { checkoutId, customerEmail: "buyer@example.test" },
  tancommerceReconcileProviderCheckout: { checkoutId },
  tancommerceListPaymentProviderConnections: {},
  tancommerceCheckPaymentProviderConnection: { providerId: "fixture" },
  tancommerceInviteSellerOnboarding: {
    sellerId: "seller-a",
    providerId: "fixture",
    currency: "USD",
    requestId: "11111111-1111-4111-8111-111111111111",
  },
  tancommerceBeginSellerOnboarding: {
    sellerId: "seller-a",
    providerId: "fixture",
    currency: "USD",
  },
  tancommerceCompleteSellerOnboarding: {
    sellerId: "seller-a",
    providerId: "fixture",
    currency: "USD",
    token: "d".repeat(64),
  },
  tancommerceGetMarketplacePolicy: {},
  tancommerceSetMarketplacePolicy: {
    expectedRevision: 0,
    defaultCommissionBps: 2500,
    feeBearer: "platform",
    routing: "payment",
  },
  tancommerceSetMarketplaceSeller: {
    sellerId: "seller-a",
    expectedRevision: 0,
    status: "active",
    commissionOverrideBps: 0,
  },
  tancommerceGetSellerOrder: { orderId: "order-missing", sellerId: "seller-a" },
  tancommerceListSellerOrders: { sellerId: "seller-a", limit: 10 },
  tancommerceListSellerPayouts: { limit: 10 },
  tancommerceRecordSellerFulfillment: {
    orderId: "order-missing",
    sellerId: "seller-a",
    expectedRevision: 0,
  },
  tancommerceRevokeSellerFulfillment: {
    orderId: "order-missing",
    sellerId: "seller-a",
    expectedRevision: 0,
  },
  tancommercePreviewMarketplaceRefund: {
    orderId: "order-missing",
    selection: { kind: "full" },
  },
  tancommerceReserveMarketplaceRefund: {
    orderId: "order-missing",
    requestId,
    exposureAcknowledged: false,
    selection: { kind: "full" },
    reviewToken: "e".repeat(64),
  },
  tancommerceGetMarketplaceRefund: { orderId: "order-missing", requestId },
  tancommerceGetStockAlertSettings: {},
  tancommerceGetStockHoldSettings: {},
  tancommerceGetStockReport: { filter: "all" },
  tancommerceGetStoreCalendarSettings: {},
  tancommerceGetCouponSetupBlueprint: {},
  tancommerceImportCouponSetupBlueprint: {
    blueprint: { schemaVersion: 1, couponEnabled: true, couponCalculation: "independent" },
    expectedVersions: { enabled: 0, calculation: 0 },
  },
  tancommerceGetCurrencyPresentation: {},
  tancommerceGetCurrencyPresentationSettings: {},
  tancommerceSaveCurrencyPresentationSettings: {
    settings: { position: "left", decimalSeparator: ".", groupSeparator: ",", fractionDigits: 2 },
    expectedVersion: "0",
  },
  tancommerceGetStoreVisibilitySettings: {},
  tancommerceGetCatalogReadiness: {},
  tancommerceGetCatalogIntegrity: {},
  tancommercePreviewOrphanVariantUnpublish: { variantIds: ["missing"] },
  tancommerceUnpublishOrphanVariants: { variantIds: ["missing"], previewToken: "0".repeat(64) },
  tancommerceSaveStoreVisibilitySettings: {
    policy: { mode: "public", scope: "commerce" },
    expectedVersion: "0",
  },
  tancommerceGetGuestCheckoutSettings: {},
  tancommerceSaveGuestCheckoutSettings: { guestCheckoutEnabled: false, expectedVersion: "0" },
  tancommerceGetSellingCountriesSettings: {},
  tancommerceGetCartNavigation: {},
  tancommerceGetCartNavigationSettings: {},
  tancommerceSaveCartNavigationSettings: { redirectAfterAdd: true, expectedVersion: "0" },
  tancommerceGetMailIdentitySettings: {},
  tancommerceSaveMailIdentitySettings: {
    identity: { name: "Store", from: "store@example.test", replyTo: "" },
    expectedVersion: "0",
  },
  tancommerceGetCheckoutPrivacyNotice: {},
  tancommerceGetCheckoutPrivacyNoticeSettings: {},
  tancommerceGetRegistrationPrivacyNotice: {},
  tancommerceGetRegistrationPrivacyNoticeSettings: {},
  tancommerceSaveRegistrationPrivacyNoticeSettings: {
    notice: "Privacy notice",
    expectedVersion: "0",
  },
  tancommerceGetOrderRetentionSettings: {},
  tancommerceSaveOrderRetentionSettings: {
    policy: {
      pending: null,
      failed: null,
      cancelled: null,
      refunded: null,
      fulfilled: null,
      removePersonalDataOnRequest: false,
    },
    expectedVersion: "0",
  },
  tancommerceSaveCheckoutPrivacyNoticeSettings: { notice: "Privacy notice", expectedVersion: "0" },
  tancommerceGetPlaceholderImageSettings: {},
  tancommerceSavePlaceholderImageSettings: { image: "/api/media/test", expectedVersion: "0" },
  tancommerceGetDimensionUnitSettings: {},
  tancommerceSaveDimensionUnitSettings: { unit: "cm", expectedVersion: "0" },
  tancommerceGetWeightUnitSettings: {},
  tancommerceSaveWeightUnitSettings: { unit: "kg", expectedVersion: "0" },
  tancommerceSearchPosCatalog: { query: "shirt", limit: 25 },
  tancommerceGetPosVariationChoices: { variantId: "sand" },
  tancommerceScanPosBarcode: { barcode: "012345678905" },
  tancommerceGetStoreProfile: {},
  tancommerceGetStoreProfileSettings: {},
  tancommerceGetPosStoreSettings: {},
  tancommerceSavePosStoreSettings: {
    settings: {
      name: "Clay Shop",
      address: { line1: "1 Main Street", city: "New York", country: "US" },
      contact: { email: "store@example.test" },
      receiptPolicy: { email: true, print: false },
    },
    expectedVersion: "0",
  },
  tancommerceGetStoreCatalogSettings: {},
  tancommerceSaveStockAlertSettings: {
    enabled: false,
    lowStockThreshold: 2,
    recipients: [],
    expectedRevision: 0,
  },
  tancommerceSaveStockHoldSettings: { holdStockMinutes: 60, expectedRevision: 0 },
  tancommerceSaveStoreCalendarSettings: { weekStartsOn: 1, expectedVersion: "0" },
  tancommerceSaveSellingCountriesSettings: {
    policy: { mode: "include", countries: ["US"] },
    expectedVersion: "0",
  },
  tancommerceSaveStoreProfileSettings: { name: "Test store", expectedVersion: "0" },
  tancommerceSaveStoreCatalogSettings: { pageSize: 12, expectedVersion: "0" },
  tancommerceGetStripeSubscriptionReminderSettings: {},
  tancommerceSaveStripeSubscriptionReminderSettings: {
    policy: {},
    ukCoolingOffEnabled: false,
    expectedVersion: "0",
  },
  tancommerceRestockMarketplaceRefund: { orderId: "order-missing", requestId },
  tancommerceRequestMarketplaceRefundNotice: { orderId: "order-missing", requestId },
  tancommerceGetPaymentException: { orderId: checkoutId },
  tancommerceListPaymentExceptions: { limit: 10 },
  tancommerceAcknowledgePaymentException: { orderId: checkoutId },
  tancommerceListMarketplaceRecovery: { kind: "payment", limit: 10 },
  tancommerceRetryMarketplaceRecovery: { kind: "payment", targetId: checkoutId },
  tancommerceGetMarketplaceDispute: { disputeObservationId: disputeId },
  tancommerceListMarketplaceDisputes: { orderId: checkoutId, limit: 10 },
  tancommerceAcknowledgeMarketplaceDisputeAlert: { disputeObservationId: disputeId },
  tancommerceListMarketplaceAudit: { requestId, limit: 10, offset: 0 },
  tancommerceSetMarketplaceAuditHold: {
    requestId,
    targetAuditId: auditId,
    reasonCode: "regulatory_review",
  },
  tancommerceReleaseMarketplaceAuditHold: {
    requestId,
    targetAuditId: auditId,
    reasonCode: "regulatory_review",
  },
  tancommercePurgeMarketplaceAudit: { requestId },
};

const expectedOperations = Object.keys(inputByName).sort();
type InputExample = (typeof inputByName)[keyof typeof inputByName];

function isInputName(name: string): name is keyof typeof inputByName {
  return Object.hasOwn(inputByName, name);
}

function configuredOptions(definition: ReturnType<typeof createTancommerceDefinition>) {
  const scope = {
    marketplace: "market-a",
    account: "acct_platformfixture",
    environment: "test",
  } as const;
  const registry = createScopedPaymentProviderRegistry();
  const initialize = vi.fn(async () => ({
    provider: "fixture",
    url: "https://checkout.example.test/session",
    sessionId: "session-fixture",
  }));
  const verify = vi.fn(
    async ({
      reference,
      amount,
    }: {
      reference: string;
      amount: { amount: number; currency: string };
    }) => ({
      status: "verified_paid" as const,
      reference,
      paymentId: "payment-fixture",
      amount,
    }),
  );
  const connectionCheck = vi.fn(async () => ({ status: "authenticated" as const }));
  const onboardingAuthorize = vi.fn(
    async ({
      session,
      sellerId,
    }: Parameters<
      NonNullable<TanCommerceOptions["marketplaceOnboarding"]>["authorizeAndResolve"]
    >[0]) =>
      session.user?.id === "market-admin"
        ? { scope, sellerSubject: `host-seller-${sellerId}` }
        : null,
  );
  const onboardingVerify = vi.fn(
    async ({
      currency,
      sellerId,
    }: Parameters<NonNullable<TanCommerceOptions["marketplaceOnboarding"]>["verify"]>[0]) => ({
      providerAccountRef: `acct-${sellerId}`,
      country: "US",
      currency,
      proofId: `proof-${sellerId}`,
    }),
  );
  registry.register(scope, {
    id: "fixture",
    label: "Fixture",
    scope,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: initialize,
    async verifyWebhook() {
      return null;
    },
  });
  const options: TanCommerceOptions = {
    definition,
    resolveCartOwner: () => null,
    resolveShopperKind: () => "account",
    shopperLists: true,
    nativeShippingAddressBook: true,
    authorizeCheckoutRecovery: deny,
    authorizeGlobalMarketplaceRecovery: deny,
    stripeCheckout: {
      successUrl: `${origin}/checkout/complete`,
      cancelUrl: `${origin}/checkout`,
    },
    marketplace: {
      lockForCheckout: async () => {},
      policyManagement: {
        marketplaceId: "market-a",
        initialPolicy: { defaultCommissionBps: 2500, feeBearer: "platform", routing: "payment" },
        authorize: deny,
        resolveSellerIdentity: async () => "a".repeat(64),
      },
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "0",
        defaultCommissionBps: 2500,
        feeBearer: "platform",
        routing: "payment",
        lines: [],
        discounts: [],
      }),
    },
    marketplaceAudit: { marketplaceId: "market-a", authorize: deny },
    marketplaceFulfillment: { authorize: deny, resolveEvidence: async () => null },
    marketplaceRefund: { authorize: deny },
    paymentException: {
      authorize: deny,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    },
    marketplaceRecovery: {
      authorize: deny,
      listAuthorizedTargets: async () => ({ targetIds: [], nextCursor: null }),
    },
    marketplaceSellerView: {
      resolveSellerId: async ({ session }) =>
        session.user?.id === "market-seller" ? "seller-a" : null,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      resolvePayoutAccess: async ({ session, sellerId }) =>
        session.user?.id === "market-seller" && sellerId === "seller-a"
          ? { scope, sellerSubject: "host-market-seller", currency: "USD" }
          : null,
      authorize: deny,
    },
    marketplaceOnboarding: {
      invitation: { sellerPortalUrl: origin + "/seller", resolveRecipient: async () => null },
      authorizeAndResolve: onboardingAuthorize,
      verify: onboardingVerify,
    },
    stripeMarketplace: {
      scope,
      resolveSellerSubjects: async () => [],
      recoveryScheduled: true,
    },
    providerCheckout: {
      registry,
      scope,
      providerId: "fixture",
      requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
      successUrl: `${origin}/checkout/complete`,
      cancelUrl: `${origin}/checkout`,
      verify,
    },
    providerConnectionChecks: {
      checks: [
        { providerId: "fixture", label: "Fixture provider", checkConnection: connectionCheck },
      ],
      authorize: deny,
    },
  };
  return { options, initialize, connectionCheck, onboardingAuthorize, onboardingVerify, scope };
}

function normalizeBody(body: unknown) {
  return z.object({ result: z.unknown().optional(), error: z.unknown().optional() }).parse(body);
}

function withoutObservedAt(value: unknown) {
  const { observedAt: _observedAt, ...result } = z
    .object({ observedAt: z.number().finite() })
    .passthrough()
    .parse(value);
  return result;
}

async function directResult(
  name: string,
  method: "GET" | "POST",
  input: InputExample,
  cookie?: string,
) {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  const headers = new Headers({ origin, "content-type": "application/json" });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  const request =
    method === "POST"
      ? new Request(url, { method: "POST", headers, body: JSON.stringify(input) })
      : (url.searchParams.set("input", JSON.stringify(input)), new Request(url, { headers }));
  const response = await createCmsApiHandler()(request);
  return { status: response.status, body: normalizeBody(await response.json()) };
}

function typedClient(cookie?: string) {
  return createCmsClient({
    baseUrl: origin,
    fetch: (input, init) => {
      const request = new Request(input, init);
      const headers = new Headers(request.headers);
      headers.set("origin", origin);
      if (cookie) {
        headers.set("cookie", cookie);
      }
      return createCmsApiHandler()(new Request(request, { headers }));
    },
  });
}

async function typedResult(name: string, input: InputExample, cookie?: string) {
  try {
    return { result: await typedClient(cookie).call(name, input) };
  } catch (error) {
    if (!(error instanceof CmsApiError)) {
      throw error;
    }
    return { error: { code: error.code, message: error.message, details: error.details } };
  }
}

it("derives every configured operation and matches HTTP and typed-client validation and denial", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const pool = createPglitePool();
  const runtime = createTancommerceRuntime({
    name: definition.name,
    resolveOwner: () => null,
    checkout: true,
    ...configured.options,
  });
  const operations = runtime.ops ?? [];
  expect(operations.map(({ name }) => name).sort()).toEqual(expectedOperations);
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) => {
        const cookie = request?.headers.get("cookie");
        if (cookie === "staff=one") {
          return {
            id: "market-admin",
            name: "Market admin",
            email: "admin@example.test",
            role: "admin",
          };
        }
        if (cookie === "seller=one") {
          return {
            id: "market-seller",
            name: "Market seller",
            email: "seller@example.test",
            role: "editor",
          };
        }
        return null;
      },
    },
  });

  try {
    await commitDocument("order", checkoutId, {
      orderNumber: checkoutId,
      checkoutAttemptId: checkoutId,
      amount: 1000,
      currency: "USD",
      items: [{ media: "/api/media/seller-private-asset" }],
      fulfillmentStatus: "ready",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    });
    const catalog = await createCmsApiHandler()(new Request(`${origin}/api/cms`));
    const agentCatalog = z
      .object({ ops: z.array(z.object({ name: z.string() })) })
      .parse(await catalog.json());
    const catalogOperations = new Set(agentCatalog.ops.map(({ name }) => name));
    expect(expectedOperations.filter((name) => catalogOperations.has(name))).toEqual([]);

    const searchUrl = new URL("/api/cms/v1/ops/listDocumentSummaries", origin);
    searchUrl.searchParams.set(
      "input",
      JSON.stringify({ collection: "checkout_attempt", search: "private", limit: 20 }),
    );
    const searchResponse = await createCmsApiHandler()(
      new Request(searchUrl, { headers: { cookie: "seller=one" } }),
    );
    expect(searchResponse.status).toBe(403);

    const getUrl = new URL("/api/cms/v1/ops/get", origin);
    getUrl.searchParams.set("input", JSON.stringify({ collection: "order", id: checkoutId }));
    const genericGet = await createCmsApiHandler()(
      new Request(getUrl, { headers: { cookie: "seller=one" } }),
    );
    expect(genericGet.status).toBe(200);
    expect(await genericGet.json()).toMatchObject({ result: null });

    const mediaUsageUrl = new URL("/api/cms/v1/ops/getMediaUsage", origin);
    mediaUsageUrl.searchParams.set("input", JSON.stringify({ urlOrId: "seller-private-asset" }));
    const mediaUsage = await createCmsApiHandler()(
      new Request(mediaUsageUrl, { headers: { cookie: "seller=one" } }),
    );
    expect(mediaUsage.status).toBe(200);
    expect(await mediaUsage.json()).toMatchObject({ result: [] });

    const mcpResponse = await createCmsApiHandler()(new Request(`${origin}/api/mcp`));
    expect(mcpResponse.status).toBe(501);

    const agentContext: CmsOpContext = {
      actor: "mcp",
      request: new Request(origin),
      access: publicContext(),
      session: {
        isAuthenticated: true,
        isAdmin: true,
        role: "admin",
        user: { id: "agent-user" },
        permissions: [],
        agent: "mcp",
      },
    };

    const publicSelection = await directResult("tancommerceGetCheckoutPaymentSelection", "GET", {});
    expect(publicSelection.status).toBe(200);
    expect(publicSelection.body.result).toEqual({ requireSelection: false });
    expect(await typedResult("tancommerceGetCheckoutPaymentSelection", {})).toEqual(
      publicSelection.body,
    );

    const publicNotice = await directResult("tancommerceGetCheckoutPrivacyNotice", "GET", {});
    expect(publicNotice.status).toBe(200);
    expect(publicNotice.body.result).toEqual({ notice: "" });
    expect(await typedResult("tancommerceGetCheckoutPrivacyNotice", {})).toEqual(publicNotice.body);

    for (const operation of operations) {
      if (!isInputName(operation.name)) {
        throw new Error(`Missing input example for ${operation.name}`);
      }
      const baseInput = inputByName[operation.name];
      const method = operation.method ?? "POST";
      const invalid = { ...baseInput, untrustedExtra: true };
      const httpInvalid = await directResult(operation.name, method, invalid);
      expect(httpInvalid.status, operation.name).toBe(400);
      expect(httpInvalid.body.error, operation.name).toBeDefined();
      expect(await typedResult(operation.name, invalid), operation.name).toEqual(httpInvalid.body);

      if (
        [
          "tancommerceGetCartNavigation",
          "tancommerceGetCheckoutPaymentSelection",
          "tancommerceGetCheckoutPrivacyNotice",
          "tancommerceGetRegistrationPrivacyNotice",
          "tancommerceGetStoreProfile",
          "tancommerceGetCurrencyPresentation",
        ].includes(operation.name)
      ) {
        continue;
      }
      const httpDenied = await directResult(operation.name, method, baseInput);
      expect(httpDenied.status, operation.name).toBeGreaterThanOrEqual(400);
      expect(httpDenied.status, operation.name).toBeLessThan(500);
      expect(httpDenied.body.error, operation.name).toBeDefined();
      expect(await typedResult(operation.name, baseInput), operation.name).toEqual(httpDenied.body);

      await expect(operation.run(baseInput, agentContext), operation.name).rejects.toThrow();
    }

    expect(configured.initialize).not.toHaveBeenCalled();
    expect(configured.connectionCheck).not.toHaveBeenCalled();
    expect(deny).not.toHaveBeenCalled();
    const privateCollections = [
      "cart",
      "checkout_attempt",
      "order",
      "payment_confirmation",
      "provider_event",
      "marketplace_policy",
      "marketplace_seller",
      "marketplace_seller_account",
      "marketplace_audit",
      "marketplace_audit_hold",
      "marketplace_onboarding_challenge",
    ];
    for (const collection of privateCollections) {
      expect(
        (await listAs(systemContext("assert denied transport made no writes"), { collection }))
          .items,
      ).toHaveLength(collection === "order" ? 1 : 0);
    }
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("persists policy and seller mutations through CMS HTTP and typed-client transports", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const policyManagement = configured.options.marketplace?.policyManagement;
  if (!policyManagement) {
    throw new Error("The transport fixture requires marketplace policy management");
  }
  policyManagement.authorize = async ({ session }) => session.user?.id === "market-admin";
  const pool = createPglitePool();
  const runtime = createTancommerceRuntime({
    name: definition.name,
    resolveOwner: () => null,
    checkout: true,
    ...configured.options,
  });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Market admin",
              email: "admin@example.test",
              role: "admin",
            }
          : null,
    },
  });

  try {
    const operations = runtime.ops ?? [];
    expect(operations.map(({ name }) => name).sort()).toEqual(expectedOperations);

    const policyByHttp = await directResult(
      "tancommerceSetMarketplacePolicy",
      "POST",
      {
        expectedRevision: 0,
        defaultCommissionBps: 3000,
        feeBearer: "platform",
        routing: "payment",
      },
      "staff=one",
    );
    expect(policyByHttp.status).toBe(200);
    expect(policyByHttp.body.result).toMatchObject({ revision: 1, defaultCommissionBps: 3000 });

    const sellerByTypedClient = await typedResult(
      "tancommerceSetMarketplaceSeller",
      {
        sellerId: "seller-a",
        expectedRevision: 0,
        status: "active",
        commissionOverrideBps: 0,
      },
      "staff=one",
    );
    expect(sellerByTypedClient).toMatchObject({
      result: { revision: 1, status: "active", commissionOverrideBps: 0 },
    });
    const sellerByHttp = await directResult(
      "tancommerceSetMarketplaceSeller",
      "POST",
      {
        sellerId: "seller-a",
        expectedRevision: 1,
        status: "active",
        commissionOverrideBps: 0,
      },
      "staff=one",
    );
    expect(sellerByHttp.status).toBe(200);
    expect(sellerByHttp.body.result).toMatchObject({ revision: 2, status: "active" });

    const policyByTypedClient = await typedResult(
      "tancommerceSetMarketplacePolicy",
      {
        expectedRevision: 1,
        defaultCommissionBps: 3500,
        feeBearer: "platform",
        routing: "payment",
      },
      "staff=one",
    );
    expect(policyByTypedClient).toMatchObject({
      result: { revision: 2, defaultCommissionBps: 3500 },
    });
    const policyRead = await directResult(
      "tancommerceGetMarketplacePolicy",
      "GET",
      {},
      "staff=one",
    );
    expect(policyRead.status).toBe(200);
    expect(await typedResult("tancommerceGetMarketplacePolicy", {}, "staff=one")).toEqual({
      result: policyRead.body.result,
    });
    expect(policyRead.body.result).toMatchObject({ revision: 2, defaultCommissionBps: 3500 });

    const storedPolicy = await listAs(systemContext("verify marketplace transport effects"), {
      collection: "marketplace_policy",
    });
    expect(storedPolicy.items).toHaveLength(1);
    expect(storedPolicy.items[0]?.doc.policy).toMatchObject({
      marketplaceId: "market-a",
      revision: 2,
      defaultCommissionBps: 3500,
      updatedBy: "market-admin",
    });
    const storedSeller = await listAs(systemContext("verify marketplace transport effects"), {
      collection: "marketplace_seller",
    });
    expect(storedSeller.items).toHaveLength(1);
    expect(storedSeller.items[0]?.doc.seller).toMatchObject({
      marketplaceId: "market-a",
      sellerId: "seller-a",
      revision: 2,
      status: "active",
      commissionOverrideBps: 0,
    });
    expect(configured.initialize).not.toHaveBeenCalled();
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("runs provider connection diagnostics through authorized CMS transports only", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const checks = configured.options.providerConnectionChecks;
  if (!checks) {
    throw new Error("The transport fixture requires provider connection checks");
  }
  checks.authorize = async ({ session, providerId }) =>
    session.user?.id === "market-admin" && providerId === "fixture";
  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Market admin",
              email: "admin@example.test",
              role: "admin",
            }
          : request?.headers.get("cookie") === "seller=one"
            ? {
                id: "market-seller",
                name: "Market seller",
                email: "seller@example.test",
                role: "editor",
              }
            : null,
    },
  });

  try {
    const staffCookie = "staff=one";
    const listing = await directResult(
      "tancommerceListPaymentProviderConnections",
      "GET",
      {},
      staffCookie,
    );
    expect(listing.status).toBe(200);
    expect(listing.body).toMatchObject({
      result: [{ providerId: "fixture", label: "Fixture provider" }],
    });
    expect(await typedResult("tancommerceListPaymentProviderConnections", {}, staffCookie)).toEqual(
      listing.body,
    );
    expect(configured.connectionCheck).not.toHaveBeenCalled();

    const httpDenied = await directResult(
      "tancommerceCheckPaymentProviderConnection",
      "GET",
      inputByName.tancommerceCheckPaymentProviderConnection,
      "seller=one",
    );
    const typedDenied = await typedResult(
      "tancommerceCheckPaymentProviderConnection",
      inputByName.tancommerceCheckPaymentProviderConnection,
      "seller=one",
    );
    expect(typedDenied).toEqual(httpDenied.body);
    expect(httpDenied.status).toBe(403);
    expect(configured.connectionCheck).not.toHaveBeenCalled();

    const checked = await typedResult(
      "tancommerceCheckPaymentProviderConnection",
      inputByName.tancommerceCheckPaymentProviderConnection,
      staffCookie,
    );
    expect(checked).toEqual({
      result: { providerId: "fixture", label: "Fixture provider", status: "authenticated" },
    });
    expect(configured.connectionCheck).toHaveBeenCalledOnce();
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("persists provider-verified seller onboarding through the typed client", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Market admin",
              email: "admin@example.test",
              role: "admin",
            }
          : null,
    },
  });

  try {
    const started = await directResult(
      "tancommerceBeginSellerOnboarding",
      "POST",
      inputByName.tancommerceBeginSellerOnboarding,
      "staff=one",
    );
    expect(started.status).toBe(200);
    const challenge = z
      .object({ result: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }) })
      .parse(started.body).result;
    const completed = await typedResult(
      "tancommerceCompleteSellerOnboarding",
      { ...inputByName.tancommerceCompleteSellerOnboarding, token: challenge.token },
      "staff=one",
    );
    expect(completed).toMatchObject({
      result: { status: "associated", sellerId: "seller-a", eligibility: "unchecked" },
    });
    expect(configured.onboardingAuthorize).toHaveBeenCalled();
    expect(configured.onboardingVerify).toHaveBeenCalledOnce();

    const accounts = await listAs(systemContext("verify typed onboarding effects"), {
      collection: "marketplace_seller_account",
    });
    expect(accounts.items).toHaveLength(2);
    expect(accounts.items.map(({ doc }) => doc.association)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "seller",
          sellerId: "seller-a",
          providerAccountRef: "acct-seller-a",
          eligibility: "unchecked",
        }),
        expect.objectContaining({
          kind: "account",
          sellerId: "seller-a",
          providerAccountRef: "acct-seller-a",
          eligibility: "unchecked",
        }),
      ]),
    );
    expect(JSON.stringify(accounts.items)).not.toContain("host-seller-seller-a");

    const challenges = await listAs(systemContext("verify onboarding challenge consumption"), {
      collection: "marketplace_onboarding_challenge",
    });
    expect(challenges.items).toHaveLength(1);
    expect(challenges.items[0]?.doc.state).toMatchObject({
      consumed: true,
      sellerId: "seller-a",
      providerId: "fixture",
    });
    expect(JSON.stringify(challenges.items)).not.toContain(challenge.token);

    const replay = await directResult(
      "tancommerceCompleteSellerOnboarding",
      "POST",
      { ...inputByName.tancommerceCompleteSellerOnboarding, token: challenge.token },
      "staff=one",
    );
    expect(replay.status).toBeGreaterThanOrEqual(400);
    expect(replay.body).toHaveProperty("error");
    expect(
      (
        await listAs(systemContext("verify onboarding replay"), {
          collection: "marketplace_seller_account",
        })
      ).items,
    ).toHaveLength(2);
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("reads and acknowledges payment exceptions through the typed client", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const paymentException = configured.options.paymentException;
  if (!paymentException) {
    throw new Error("The transport fixture requires payment exception operations");
  }
  paymentException.authorize = async ({ session, orderId }) =>
    session.user?.id === "market-admin" && orderId === checkoutId;
  paymentException.listAuthorizedOrders = async ({ session }) =>
    session.user?.id === "market-admin"
      ? { orderIds: [checkoutId], nextCursor: null }
      : { orderIds: [], nextCursor: null };

  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Marketplace admin",
              email: "admin@example.test",
              role: "admin",
            }
          : request?.headers.get("cookie") === "seller=one"
            ? {
                id: "market-seller",
                name: "Marketplace seller",
                email: "seller@example.test",
                role: "editor",
              }
            : null,
    },
  });

  try {
    await commitDocument("order", checkoutId, {
      orderNumber: checkoutId,
      checkoutAttemptId: checkoutId,
      stripePaymentIntentId: "pi_payment_exception_fixture",
      amount: 1000,
      currency: "USD",
      items: [],
      fulfillmentStatus: "exception",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    });
    const exceptionId = `payment-exception-${createHash("sha256")
      .update(JSON.stringify(["paid_stock_unavailable", checkoutId]))
      .digest("hex")}`;
    await commitDocument(
      "payment_exception",
      exceptionId,
      {
        exception: {
          orderId: checkoutId,
          provider: "fixture",
          kind: "paid_stock_unavailable",
          status: "open",
          createdAt: Date.now(),
          notification: "not_configured",
        },
        published: false,
      },
      {
        ctx: systemContext("seed payment exception transport fixture"),
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );

    let typedDenied = false;
    try {
      await typedClient().call("tancommerceGetPaymentException", { orderId: checkoutId });
    } catch (error) {
      typedDenied = error instanceof CmsApiError;
    }
    expect(typedDenied).toBe(true);
    expect(
      (
        await listAs(systemContext("verify denied typed payment-exception read"), {
          collection: "payment_exception",
        })
      ).items,
    ).toHaveLength(1);

    const typedList = await typedClient("staff=one").call("tancommerceListPaymentExceptions", {
      limit: 10,
    });
    expect(typedList).toMatchObject({
      items: [{ orderId: checkoutId, provider: "fixture", status: "open" }],
      nextCursor: null,
    });
    const typedAcknowledgement = await typedClient("staff=one").call(
      "tancommerceAcknowledgePaymentException",
      { orderId: checkoutId },
    );
    expect(typedAcknowledgement).toMatchObject({
      orderId: checkoutId,
      status: "open",
      acknowledgement: { actor: "market-admin" },
    });
    const repeatedAcknowledgement = await typedClient("staff=one").call(
      "tancommerceAcknowledgePaymentException",
      { orderId: checkoutId },
    );
    expect(repeatedAcknowledgement).toEqual(typedAcknowledgement);
    const httpAcknowledgement = await directResult(
      "tancommerceAcknowledgePaymentException",
      "POST",
      { orderId: checkoutId },
      "staff=one",
    );
    expect(httpAcknowledgement.status).toBe(200);
    expect(httpAcknowledgement.body.result).toEqual(typedAcknowledgement);

    const httpRead = await directResult(
      "tancommerceGetPaymentException",
      "GET",
      { orderId: checkoutId },
      "staff=one",
    );
    expect(httpRead.status).toBe(200);
    expect(httpRead.body.result).toEqual(typedAcknowledgement);
    const stored = await listAs(systemContext("verify payment-exception acknowledgement"), {
      collection: "payment_exception",
    });
    expect(stored.items[0]?.doc.exception).toMatchObject({
      orderId: checkoutId,
      status: "open",
      acknowledgement: { actor: "market-admin" },
    });
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("lists, holds, releases, and purges marketplace audit events across CMS transports", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const audit = configured.options.marketplaceAudit;
  if (!audit) {
    throw new Error("The transport fixture requires marketplace audit operations");
  }
  audit.retentionDays = 1;
  const authorizedActions: Array<string> = [];
  audit.authorize = async ({ session, action }) => {
    authorizedActions.push(action);
    return session.user?.id === "market-admin";
  };

  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Marketplace admin",
              email: "admin@example.test",
              role: "admin",
            }
          : null,
    },
  });

  try {
    const storage = await getCheckoutStorage();
    const heldSeed = await storage.transaction((tx) =>
      appendMarketplaceAudit(
        tx,
        {
          marketplaceId: "market-a",
          actor: "seed-system",
          action: "marketplace.policy.updated",
          outcome: "success",
          targetType: "marketplace",
          targetId: "market-a",
          at: 1,
        },
        "transport-held-audit-record",
      ),
    );
    const purgeableSeed = await storage.transaction((tx) =>
      appendMarketplaceAudit(
        tx,
        {
          marketplaceId: "market-a",
          actor: "seed-system",
          action: "marketplace.seller.updated",
          outcome: "success",
          targetType: "seller",
          targetId: "seller-a",
          at: 2,
        },
        "transport-purgeable-audit-record",
      ),
    );

    const requestId = "00000000-0000-4000-8000-000000000010";
    const listInput = { requestId, limit: 10, offset: 0 };
    const deniedList = await typedResult("tancommerceListMarketplaceAudit", listInput);
    expect(deniedList).toHaveProperty("error");
    expect(
      (
        await listAs(systemContext("verify denied audit transport"), {
          collection: marketplaceAuditCollection.name,
        })
      ).items,
    ).toHaveLength(2);

    const listed = await typedClient("staff=one").call(
      "tancommerceListMarketplaceAudit",
      listInput,
    );
    const httpListed = await directResult(
      "tancommerceListMarketplaceAudit",
      "GET",
      listInput,
      "staff=one",
    );
    expect(httpListed.status).toBe(200);
    expect(httpListed.body.result).toEqual(listed);
    expect(listed).toMatchObject({ total: 3 });
    expect(listed.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: heldSeed.id }),
        expect.objectContaining({ id: purgeableSeed.id }),
      ]),
    );

    const holdInput = {
      requestId,
      targetAuditId: heldSeed.id,
      reasonCode: "regulatory_review",
    } as const;
    expect(
      await typedClient("staff=one").call("tancommerceSetMarketplaceAuditHold", holdInput),
    ).toEqual({ status: "held", targetAuditId: heldSeed.id });
    const repeatedHold = await directResult(
      "tancommerceSetMarketplaceAuditHold",
      "POST",
      holdInput,
      "staff=one",
    );
    expect(repeatedHold.status).toBe(200);
    expect(repeatedHold.body.result).toEqual({ status: "held", targetAuditId: heldSeed.id });
    const holdId = `hold-${createHash("sha256")
      .update(JSON.stringify(["market-a", heldSeed.id]))
      .digest("hex")}`;
    expect(
      await getAs(systemContext("verify typed audit hold"), {
        collection: marketplaceAuditHoldCollection.name,
        id: holdId,
      }),
    ).toMatchObject({ doc: { active: true, revision: 1, targetAuditId: heldSeed.id } });

    expect(
      await typedClient("staff=one").call("tancommercePurgeMarketplaceAudit", { requestId }),
    ).toMatchObject({ purgedCount: 1 });
    const httpPurgeableSeed = await storage.transaction((tx) =>
      appendMarketplaceAudit(
        tx,
        {
          marketplaceId: "market-a",
          actor: "seed-system",
          action: "marketplace.seller.updated",
          outcome: "success",
          targetType: "seller",
          targetId: "seller-b",
          at: 3,
        },
        "transport-http-purgeable-audit-record",
      ),
    );
    const repeatedPurge = await directResult(
      "tancommercePurgeMarketplaceAudit",
      "POST",
      { requestId: "00000000-0000-4000-8000-000000000012" },
      "staff=one",
    );
    expect(repeatedPurge.status).toBe(200);
    expect(repeatedPurge.body.result).toMatchObject({ purgedCount: 1 });
    expect(
      await getAs(systemContext("verify HTTP audit purge effect"), {
        collection: marketplaceAuditCollection.name,
        id: httpPurgeableSeed.id,
      }),
    ).toBeNull();
    expect(
      await getAs(systemContext("verify legal hold prevented audit purge"), {
        collection: marketplaceAuditCollection.name,
        id: heldSeed.id,
      }),
    ).not.toBeNull();
    expect(
      await getAs(systemContext("verify unheld audit purge"), {
        collection: marketplaceAuditCollection.name,
        id: purgeableSeed.id,
      }),
    ).toBeNull();

    const release = await directResult(
      "tancommerceReleaseMarketplaceAuditHold",
      "POST",
      { ...holdInput, requestId: "00000000-0000-4000-8000-000000000011" },
      "staff=one",
    );
    expect(release).toMatchObject({
      status: 200,
      body: { result: { status: "released", targetAuditId: heldSeed.id } },
    });
    expect(
      await typedClient("staff=one").call("tancommerceReleaseMarketplaceAuditHold", {
        ...holdInput,
        requestId: "00000000-0000-4000-8000-000000000011",
      }),
    ).toEqual(release.body.result);
    expect(
      await getAs(systemContext("verify HTTP audit hold release"), {
        collection: marketplaceAuditHoldCollection.name,
        id: holdId,
      }),
    ).toMatchObject({ doc: { active: false, revision: 2, targetAuditId: heldSeed.id } });
    expect(authorizedActions).toEqual([
      "read",
      "read",
      "set_hold",
      "set_hold",
      "purge",
      "purge",
      "release_hold",
      "release_hold",
    ]);
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("reads marketplace recovery and dispute evidence across HTTP and typed transports", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const recovery = configured.options.marketplaceRecovery;
  if (!recovery) {
    throw new Error("The transport fixture requires marketplace recovery");
  }
  const confirmationId = "confirmation-marketplace-transport";
  recovery.authorize = async ({ session, checkoutId: targetId }) =>
    session.user?.id === "market-admin" && targetId === checkoutId;
  recovery.listAuthorizedTargets = async ({ session, kind }) => {
    if (session.user?.id !== "market-admin") {
      return { targetIds: [], nextCursor: null };
    }
    return {
      targetIds: kind === "payment" ? [confirmationId] : [checkoutId],
      nextCursor: null,
    };
  };

  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Market admin",
              email: "admin@example.test",
              role: "admin",
            }
          : request?.headers.get("cookie") === "seller=one"
            ? {
                id: "market-seller",
                name: "Market seller",
                email: "seller@example.test",
                role: "editor",
              }
            : null,
    },
  });

  try {
    await commitDocument(
      "checkout_attempt",
      checkoutId,
      {
        cartKey: "shop:transport-owner",
        expiresAt: Date.now() + 60_000,
        variantIds: ["sand"],
        quote: {
          version: createHash("sha256").update("marketplace-recovery-transport").digest("hex"),
          subtotal: 1200,
          payableAmount: 1200,
          currency: "USD",
          items: [{ variantId: "sand", quantity: 1 }],
        },
        marketplaceEnabled: true,
        marketplaceAllocation: { marketplaceId: "market-a" },
        paymentStatus: "paid",
        published: false,
      },
      { ctx: systemContext("seed marketplace transport checkout") },
    );
    await commitDocument(
      "product_variant",
      "sand",
      {
        sku: "MARKETPLACE-TRANSPORT-SAND",
        priceCents: 1200,
        currency: "USD",
        trackInventory: true,
        inventory: 4,
        published: false,
      },
      { ctx: systemContext("seed marketplace recovery inventory") },
    );
    await commitDocument(
      "payment_confirmation",
      confirmationId,
      {
        stripeEventId: "evt_marketplace_transport",
        stripeAccountId: "acct_fixture",
        checkoutAttemptId: checkoutId,
        stripeSessionId: "cs_test_marketplace_transport",
        amount: 1200,
        currency: "USD",
        outcome: "pending",
        processingState: "pending",
        diagnostic: {
          diagnosticCode: "missing_evidence",
          observedAmount: null,
          observedCurrency: null,
        },
        published: false,
      },
      { ctx: systemContext("seed marketplace recovery confirmation") },
    );
    await commitDocument(
      "order",
      checkoutId,
      {
        orderNumber: checkoutId,
        checkoutAttemptId: checkoutId,
        amount: 1200,
        currency: "USD",
        items: [{ variantId: "sand", quantity: 1 }],
        status: "paid",
        paymentStatus: "paid",
        fulfillmentStatus: "exception",
        published: false,
      },
      { ctx: systemContext("seed marketplace dispute order") },
    );

    const providerUpdatedAt = "2026-12-13T11:00:00.000Z";
    const disputeStatus = "pending";
    const disputeProviderId = "987654321";
    const disputeObservationId = `dispute-${createHash("sha256")
      .update(
        JSON.stringify([
          "paystack",
          "market-a",
          "123",
          "test",
          disputeProviderId,
          providerUpdatedAt,
          disputeStatus,
        ]),
      )
      .digest("hex")}`;
    const observation = {
      orderId: checkoutId,
      marketplaceId: "market-a",
      provider: "paystack",
      account: "123",
      environment: "test",
      disputeId: disputeProviderId,
      providerStatus: disputeStatus,
      providerUpdatedAt,
      observedAt: Date.now(),
      currency: "USD",
      paymentAmount: 1200,
      disputedAmount: "unknown",
      sellerAllocations: [{ sellerId: "seller-a", amount: 840 }],
      sellerRecovery: "not_observed",
      alert: {
        createdAt: Date.now(),
        initial: { attempts: 0, state: "pending", nextAttemptAt: 0 },
        escalation: { attempts: 0, state: "pending", nextAttemptAt: 0 },
      },
    } as const;
    await commitDocument(
      marketplaceDisputeCollection.name,
      disputeObservationId,
      { orderId: checkoutId, observation, published: false },
      { ctx: systemContext("seed dispute transport evidence") },
    );

    const recoveryInput = { kind: "payment", limit: 10 } as const;
    const httpRecovery = await directResult(
      "tancommerceListMarketplaceRecovery",
      "GET",
      recoveryInput,
      "staff=one",
    );
    expect(httpRecovery.status).toBe(200);
    expect(
      await typedResult("tancommerceListMarketplaceRecovery", recoveryInput, "staff=one"),
    ).toEqual({ result: httpRecovery.body.result });
    expect(httpRecovery.body.result).toMatchObject({
      items: [
        {
          confirmationId,
          checkoutId,
          processingState: "pending",
          outcome: "pending",
          expectedAmount: 1200,
          expectedCurrency: "USD",
        },
      ],
      nextCursor: null,
    });

    const fulfillmentRecoveryInput = { kind: "fulfillment", limit: 10 } as const;
    const httpFulfillmentRecovery = await directResult(
      "tancommerceListMarketplaceRecovery",
      "GET",
      fulfillmentRecoveryInput,
      "staff=one",
    );
    expect(httpFulfillmentRecovery.status).toBe(200);
    expect(
      await typedResult(
        "tancommerceListMarketplaceRecovery",
        fulfillmentRecoveryInput,
        "staff=one",
      ),
    ).toEqual({ result: httpFulfillmentRecovery.body.result });
    expect(httpFulfillmentRecovery.body.result).toMatchObject({
      items: [{ orderId: checkoutId, checkoutId, fulfillmentStatus: "exception" }],
    });

    const retryInput = { kind: "fulfillment", targetId: checkoutId } as const;
    const typedRetry = await typedResult(
      "tancommerceRetryMarketplaceRecovery",
      retryInput,
      "staff=one",
    );
    expect(typedRetry).toMatchObject({
      result: { orderId: checkoutId, fulfillmentStatus: "ready" },
    });
    const httpRetry = await directResult(
      "tancommerceRetryMarketplaceRecovery",
      "POST",
      retryInput,
      "staff=one",
    );
    expect(httpRetry.status).toBe(200);
    expect(typedRetry).toEqual({ result: httpRetry.body.result });
    expect(
      await getAs(systemContext("verify marketplace recovery effects"), {
        collection: "product_variant",
        id: "sand",
      }),
    ).toMatchObject({ doc: { inventory: 3 } });

    const getInput = { disputeObservationId } as const;
    const httpDispute = await directResult(
      "tancommerceGetMarketplaceDispute",
      "GET",
      getInput,
      "staff=one",
    );
    expect(httpDispute.status).toBe(200);
    expect(await typedResult("tancommerceGetMarketplaceDispute", getInput, "staff=one")).toEqual({
      result: httpDispute.body.result,
    });

    const listInput = { orderId: checkoutId, limit: 10 } as const;
    const httpList = await directResult(
      "tancommerceListMarketplaceDisputes",
      "GET",
      listInput,
      "staff=one",
    );
    expect(httpList.status).toBe(200);
    expect(await typedResult("tancommerceListMarketplaceDisputes", listInput, "staff=one")).toEqual(
      { result: httpList.body.result },
    );
    expect(httpList.body.result).toMatchObject({
      items: [{ disputeObservationId, orderId: checkoutId, provider: "paystack" }],
      nextCursor: null,
    });

    const acknowledged = await typedResult(
      "tancommerceAcknowledgeMarketplaceDisputeAlert",
      getInput,
      "staff=one",
    );
    expect(acknowledged).toMatchObject({ result: { duplicate: false } });
    const repeated = await directResult(
      "tancommerceAcknowledgeMarketplaceDisputeAlert",
      "POST",
      getInput,
      "staff=one",
    );
    expect(repeated.body).toMatchObject({ result: { duplicate: true } });
    expect(
      (await typedResult("tancommerceGetMarketplaceDispute", getInput, "staff=one")).result,
    ).toMatchObject({ alert: { acknowledgedAt: expect.any(Number) } });

    const denied = await directResult(
      "tancommerceListMarketplaceDisputes",
      "GET",
      listInput,
      "seller=one",
    );
    expect(denied.status).toBe(404);
    expect(
      (
        await listAs(systemContext("verify denied dispute read"), {
          collection: marketplaceDisputeCollection.name,
        })
      ).items,
    ).toHaveLength(1);
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("keeps seller-scoped order and fulfillment effects consistent across HTTP and typed transports", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const sellerView = configured.options.marketplaceSellerView;
  const fulfillment = configured.options.marketplaceFulfillment;
  if (!sellerView || !fulfillment) {
    throw new Error("The transport fixture requires seller view and fulfillment operations");
  }
  sellerView.authorize = async ({ session, sellerId }) =>
    session.user?.id === "market-seller" && sellerId === "seller-a";
  sellerView.listAuthorizedOrders = async ({ session, sellerId }) =>
    session.user?.id === "market-seller" && sellerId === "seller-a"
      ? { orderIds: [checkoutId], nextCursor: null }
      : { orderIds: [], nextCursor: null };
  fulfillment.authorize = async ({ session, sellerId }) =>
    session.user?.id === "market-seller" && sellerId === "seller-a";
  const resolveEvidence = vi.fn(async () => ({
    evidenceRevision: "seller-fulfillment-v1",
    units: [{ lineId: "sand", quantity: 1 }],
  }));
  fulfillment.resolveEvidence = resolveEvidence;
  let payoutSubject = "host-market-seller";
  let changePayoutSubjectDuringRead = false;
  const resolvePayoutAccess = vi.fn(async ({ session, sellerId }) =>
    session.user?.id === "market-seller" && sellerId === "seller-a"
      ? { scope: configured.scope, sellerSubject: payoutSubject, currency: "USD" }
      : null,
  );
  sellerView.resolvePayoutAccess = resolvePayoutAccess;

  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "seller=one"
          ? {
              id: "market-seller",
              name: "Market seller",
              email: "seller@example.test",
              role: "editor",
            }
          : null,
    },
  });

  try {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    const stripeRequests: Array<{ path: string; stripeAccount: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
        const url = new URL(
          typeof value === "string" ? value : "url" in value ? value.url : value.href,
        );
        const headers = new Headers(
          init?.headers ??
            (typeof value !== "string" && "headers" in value ? value.headers : undefined),
        );
        stripeRequests.push({
          path: url.pathname,
          stripeAccount: headers.get("stripe-account"),
        });
        if (url.pathname === "/v1/account") {
          return Response.json({ id: configured.scope.account, object: "account" });
        }
        if (url.pathname === "/v1/payouts") {
          if (changePayoutSubjectDuringRead) {
            payoutSubject = "changed-host-market-seller";
          }
          return Response.json({
            object: "list",
            has_more: false,
            data: [
              {
                id: "po_sellerpayout",
                object: "payout",
                amount: 630,
                arrival_date: 1_800_000_000,
                created: 1_799_900_000,
                currency: "usd",
                livemode: false,
                status: "paid",
                method: "standard",
                type: "bank_account",
                destination: "ba_private_seller_destination",
                failure_message: "private payout details",
              },
            ],
          });
        }
        return Response.json(
          { error: { message: "unexpected Stripe fixture request" } },
          { status: 404 },
        );
      }),
    );
    const subjectHash = createHash("sha256").update(payoutSubject).digest("hex");
    const proofHash = createHash("sha256").update("seller-transport-stripe-proof").digest("hex");
    const checkedAt = Date.now();
    const association = {
      scope: configured.scope,
      providerId: "stripe",
      sellerId: "seller-a",
      subjectHash,
      providerAccountRef: "acct_marketseller",
      country: "US",
      currency: "USD",
      proofHash,
      checkedAt,
      eligibility: "capability_active",
      capabilityCheckedAt: checkedAt,
      actor: "seller-transport-test",
    } as const;
    const sellerAssociationId = `seller-${createHash("sha256")
      .update(
        JSON.stringify([
          "stripe",
          configured.scope.marketplace,
          configured.scope.account,
          configured.scope.environment,
          "seller-a",
          "USD",
        ]),
      )
      .digest("hex")}`;
    const accountAssociationId = `account-${createHash("sha256")
      .update(
        JSON.stringify([
          "stripe",
          configured.scope.account,
          configured.scope.environment,
          "acct_marketseller",
        ]),
      )
      .digest("hex")}`;
    await commitDocument(
      "marketplace_seller_account",
      sellerAssociationId,
      { association: { ...association, kind: "seller" }, published: false },
      { ctx: systemContext("seed payout seller association") },
    );
    await commitDocument(
      "marketplace_seller_account",
      accountAssociationId,
      { association: { ...association, kind: "account" }, published: false },
      { ctx: systemContext("seed payout account association") },
    );
    expect(
      await (
        await getCheckoutStorage()
      ).transaction((transaction) =>
        getStripeSellerPayoutRecipient(transaction, {
          scope: configured.scope,
          sellerId: "seller-a",
          sellerSubject: payoutSubject,
          currency: "USD",
        }),
      ),
    ).toEqual({ recipientId: "acct_marketseller" });

    const version = createHash("sha256").update("seller-transport-quote").digest("hex");
    const quote = {
      version,
      currency: "USD",
      subtotal: 1200,
      payableAmount: 1200,
      items: [
        { variantId: "sand", quantity: 1, unitAmount: 700, currency: "USD" },
        { variantId: "slate", quantity: 1, unitAmount: 500, currency: "USD" },
      ],
      adjustments: { shipping: 0, discount: 0, tax: 0 },
    };
    const allocation = createMarketplaceAllocation({
      currency: "USD",
      marketplaceId: "market-a",
      policyRevision: "policy-v1",
      defaultCommissionBps: 1000,
      feeBearer: "platform",
      routing: "fulfillment",
      shipping: 0,
      tax: 0,
      payableAmount: 1200,
      lines: [
        { id: "sand", sellerId: "seller-a", quantity: 1, unitAmount: 700 },
        { id: "slate", sellerId: "seller-b", quantity: 1, unitAmount: 500 },
      ],
      discounts: [],
    });
    await commitDocument(
      "checkout_attempt",
      checkoutId,
      {
        cartKey: "shop:seller-transport-owner",
        expiresAt: Date.now() + 60_000,
        paymentStatus: "paid",
        reservationState: "consumed",
        quote,
        marketplaceEnabled: true,
        marketplaceAllocation: allocation,
        published: false,
      },
      { ctx: systemContext("seed seller transport checkout") },
    );
    await commitDocument(
      "order",
      checkoutId,
      {
        orderNumber: checkoutId,
        checkoutAttemptId: checkoutId,
        amount: quote.payableAmount,
        currency: quote.currency,
        items: quote.items,
        fulfillmentStatus: "ready",
        status: "paid",
        paymentStatus: "paid",
        published: false,
      },
      { ctx: systemContext("seed seller transport order") },
    );

    const sellerCookie = "seller=one";
    const getInput = { orderId: checkoutId, sellerId: "seller-a" } as const;
    const httpOrder = await directResult(
      "tancommerceGetSellerOrder",
      "GET",
      getInput,
      sellerCookie,
    );
    expect(httpOrder.status).toBe(200);
    const typedOrder = await typedResult("tancommerceGetSellerOrder", getInput, sellerCookie);
    expect(typedOrder).toEqual({ result: httpOrder.body.result });
    expect(httpOrder.body.result).toMatchObject({
      orderId: checkoutId,
      sellerId: "seller-a",
      allocationStatus: "allocated",
      sellerShare: 630,
      lines: [{ lineId: "sand", quantity: 1, unitAmount: 700, commission: 70, sellerShare: 630 }],
    });
    expect(JSON.stringify(httpOrder.body.result)).not.toContain("seller-b");

    const listInput = { sellerId: "seller-a", limit: 10 } as const;
    const httpList = await directResult(
      "tancommerceListSellerOrders",
      "GET",
      listInput,
      sellerCookie,
    );
    expect(httpList.status).toBe(200);
    const typedList = await typedResult("tancommerceListSellerOrders", listInput, sellerCookie);
    expect(typedList).toEqual({ result: httpList.body.result });
    expect(httpList.body.result).toMatchObject({
      items: [{ orderId: checkoutId, sellerId: "seller-a", sellerShare: 630 }],
      nextCursor: null,
    });

    const payoutInput = { limit: 10 } as const;
    const httpPayouts = await directResult(
      "tancommerceListSellerPayouts",
      "GET",
      payoutInput,
      sellerCookie,
    );
    expect(httpPayouts.status).toBe(200);
    const typedPayouts = await typedResult(
      "tancommerceListSellerPayouts",
      payoutInput,
      sellerCookie,
    );
    const typedPayoutResult = z.object({ result: z.unknown() }).parse(typedPayouts).result;
    expect(withoutObservedAt(typedPayoutResult)).toEqual(
      withoutObservedAt(httpPayouts.body.result),
    );
    expect(process.env.STRIPE_SECRET_KEY).toBe("sk_test_fixture");
    expect(resolvePayoutAccess).toHaveBeenCalledTimes(4);
    expect(stripeRequests.map(({ path }) => path)).toContain("/v1/payouts");
    expect(httpPayouts.body.result).toMatchObject({
      status: "observed",
      hasMore: false,
      nextCursor: null,
      payouts: [{ payoutId: "po_sellerpayout", amount: 630, currency: "USD", status: "paid" }],
      observedAt: expect.any(Number),
    });
    expect(JSON.stringify(httpPayouts.body.result)).not.toContain("acct_marketseller");
    expect(JSON.stringify(httpPayouts.body.result)).not.toContain("ba_private_seller_destination");
    expect(JSON.stringify(httpPayouts.body.result)).not.toContain("private payout details");
    expect(stripeRequests).toContainEqual({
      path: "/v1/payouts",
      stripeAccount: "acct_marketseller",
    });

    const payoutRequestCount = stripeRequests.filter(({ path }) => path === "/v1/payouts").length;
    const spoofedPayoutInput = { limit: 10, sellerId: "seller-b" } as InputExample;
    const httpSpoofedPayouts = await directResult(
      "tancommerceListSellerPayouts",
      "GET",
      spoofedPayoutInput,
      sellerCookie,
    );
    const typedSpoofedPayouts = await typedResult(
      "tancommerceListSellerPayouts",
      spoofedPayoutInput,
      sellerCookie,
    );
    expect(httpSpoofedPayouts.status).toBe(400);
    expect(typedSpoofedPayouts).toEqual(httpSpoofedPayouts.body);
    expect(stripeRequests.filter(({ path }) => path === "/v1/payouts")).toHaveLength(
      payoutRequestCount,
    );

    changePayoutSubjectDuringRead = true;
    const changedIdentityPayouts = await typedResult(
      "tancommerceListSellerPayouts",
      payoutInput,
      sellerCookie,
    );
    changePayoutSubjectDuringRead = false;
    payoutSubject = "host-market-seller";
    expect(changedIdentityPayouts).toEqual({ result: { status: "unavailable" } });

    const spoofed = { orderId: checkoutId, sellerId: "seller-b" } as const;
    const httpSpoofed = await directResult(
      "tancommerceGetSellerOrder",
      "GET",
      spoofed,
      sellerCookie,
    );
    const typedSpoofed = await typedResult("tancommerceGetSellerOrder", spoofed, sellerCookie);
    expect(httpSpoofed.status).toBe(403);
    expect(typedSpoofed).toEqual(httpSpoofed.body);
    expect(httpSpoofed.body.error).toBeDefined();

    const recordInput = { orderId: checkoutId, sellerId: "seller-a", expectedRevision: 0 } as const;
    const httpRecord = await directResult(
      "tancommerceRecordSellerFulfillment",
      "POST",
      recordInput,
      sellerCookie,
    );
    expect(httpRecord.status).toBe(200);
    expect(httpRecord.body.result).toEqual({ status: "fulfilled", revision: 1 });
    const ledgerId = `fulfillment-ledger-${createHash("sha256").update(checkoutId).digest("hex")}`;
    const storedFulfillment = await getAs(systemContext("verify HTTP seller fulfillment effect"), {
      collection: marketplaceFulfillmentLedgerCollection.name,
      id: ledgerId,
    });
    expect(storedFulfillment?.doc.ledger).toMatchObject({
      orderId: checkoutId,
      events: [
        {
          kind: "fulfilled",
          sellerId: "seller-a",
          revision: 1,
          evidenceRevision: "seller-fulfillment-v1",
          units: [{ lineId: "sand", quantity: 1 }],
        },
      ],
    });

    const revokeInput = { orderId: checkoutId, sellerId: "seller-a", expectedRevision: 1 } as const;
    const typedRevoke = await typedResult(
      "tancommerceRevokeSellerFulfillment",
      revokeInput,
      sellerCookie,
    );
    expect(typedRevoke).toEqual({
      result: { status: "revoked", revision: 2, reconciliationRequired: false },
    });
    const storedRevocation = await getAs(systemContext("verify typed seller revocation effect"), {
      collection: marketplaceFulfillmentLedgerCollection.name,
      id: ledgerId,
    });
    expect(storedRevocation?.doc.ledger).toMatchObject({
      events: [
        { kind: "fulfilled", revision: 1, sellerId: "seller-a" },
        { kind: "revoked", revision: 2, sellerId: "seller-a", actor: "market-seller" },
      ],
    });

    const httpReplay = await directResult(
      "tancommerceRevokeSellerFulfillment",
      "POST",
      revokeInput,
      sellerCookie,
    );
    const typedReplay = await typedResult(
      "tancommerceRevokeSellerFulfillment",
      revokeInput,
      sellerCookie,
    );
    expect(httpReplay.status).toBe(409);
    expect(typedReplay).toEqual(httpReplay.body);
    expect(resolveEvidence).toHaveBeenCalledOnce();
    const afterReplay = await getAs(
      systemContext("verify fulfillment replay did not add effects"),
      {
        collection: marketplaceFulfillmentLedgerCollection.name,
        id: ledgerId,
      },
    );
    const replayEvents = z
      .object({
        events: z.array(
          z.object({ kind: z.enum(["fulfilled", "revoked", "claimed"]), revision: z.int() }),
        ),
      })
      .passthrough()
      .parse(afterReplay?.doc.ledger).events;
    expect(replayEvents).toHaveLength(2);
    expect(replayEvents.map(({ kind, revision }) => ({ kind, revision }))).toEqual([
      { kind: "fulfilled", revision: 1 },
      { kind: "revoked", revision: 2 },
    ]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await closeStore();
    await pool.end();
  }
}, 60_000);

it("matches authorized marketplace refund transport effects and prevents duplicate restock or notice", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const configured = configuredOptions(definition);
  const refund = configured.options.marketplaceRefund;
  if (!refund) {
    throw new Error("The transport fixture requires marketplace refund operations");
  }
  refund.authorize = async ({ session }) => session.user?.id === "market-admin";

  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [tancommerce(configured.options)],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Market admin",
              email: "admin@example.test",
              role: "admin",
            }
          : null,
    },
  });

  try {
    const version = createHash("sha256").update("refund-transport-quote").digest("hex");
    const quote = {
      version,
      currency: "USD",
      subtotal: 1200,
      payableAmount: 1200,
      items: [
        { variantId: "sand", quantity: 1, unitAmount: 700, currency: "USD" },
        { variantId: "slate", quantity: 1, unitAmount: 500, currency: "USD" },
      ],
      adjustments: { shipping: 0, discount: 0, tax: 0 },
    };
    const allocation = createMarketplaceAllocation({
      currency: "USD",
      marketplaceId: "market-a",
      policyRevision: "policy-v1",
      defaultCommissionBps: 1000,
      feeBearer: "platform",
      routing: "payment",
      shipping: 0,
      tax: 0,
      payableAmount: 1200,
      lines: [
        { id: "sand", sellerId: "seller-a", quantity: 1, unitAmount: 700 },
        { id: "slate", sellerId: "seller-b", quantity: 1, unitAmount: 500 },
      ],
      discounts: [],
    });
    await commitDocument(
      "checkout_attempt",
      checkoutId,
      {
        cartKey: "shop:refund-transport-owner",
        expiresAt: Date.now() + 60_000,
        paymentStatus: "paid",
        reservationState: "consumed",
        variantIds: ["sand", "slate"],
        quote,
        completedEffects: ["payment", "order", "reservation", "inventory:sand", "inventory:slate"],
        marketplaceEnabled: true,
        marketplaceAllocation: allocation,
        published: false,
      },
      { ctx: systemContext("seed marketplace refund transport checkout") },
    );
    await commitDocument(
      "order",
      checkoutId,
      {
        orderNumber: checkoutId,
        checkoutAttemptId: checkoutId,
        amount: quote.payableAmount,
        currency: quote.currency,
        items: quote.items,
        fulfillmentStatus: "ready",
        status: "paid",
        paymentStatus: "paid",
        published: false,
      },
      { ctx: systemContext("seed marketplace refund transport order") },
    );
    for (const [id, priceCents] of [
      ["sand", 700],
      ["slate", 500],
    ] as const) {
      await commitDocument(
        productVariantCollection.name,
        id,
        {
          sku: id,
          priceCents,
          currency: "USD",
          trackInventory: true,
          inventory: 0,
          isActive: true,
          published: false,
        },
        { ctx: systemContext("seed refund transport inventory") },
      );
    }

    const staffCookie = "staff=one";
    const selection = {
      kind: "partial",
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    } as const;
    const previewInput = { orderId: checkoutId, selection };
    const httpPreview = await directResult(
      "tancommercePreviewMarketplaceRefund",
      "GET",
      previewInput,
      staffCookie,
    );
    expect(httpPreview.status).toBe(200);
    expect(
      await typedResult("tancommercePreviewMarketplaceRefund", previewInput, staffCookie),
    ).toEqual({
      result: httpPreview.body.result,
    });
    expect(httpPreview.body.result).toMatchObject({
      status: "preview",
      amount: 700,
      currency: "USD",
      sellerRecoveryStatus: "manual_review_required",
      requiresExposureAcknowledgement: true,
    });

    const requestId = "00000000-0000-4000-8000-000000000002";
    const reservationInput = {
      orderId: checkoutId,
      requestId,
      exposureAcknowledged: true,
      selection,
      reviewToken: z.object({ reviewToken: z.hash("sha256") }).parse(httpPreview.body.result)
        .reviewToken,
    };
    const staleInput = { ...reservationInput, reviewToken: "f".repeat(64) };
    const httpStale = await directResult(
      "tancommerceReserveMarketplaceRefund",
      "POST",
      staleInput,
      staffCookie,
    );
    expect(httpStale.status).toBe(409);
    expect(httpStale.body.error).toBeDefined();
    expect(
      await typedResult("tancommerceReserveMarketplaceRefund", staleInput, staffCookie),
    ).toEqual(httpStale.body);
    expect(
      (
        await listAs(systemContext("assert stale refund review made no reservation"), {
          collection: marketplaceRefundLedgerCollection.name,
        })
      ).items,
    ).toHaveLength(0);

    const httpReserved = await directResult(
      "tancommerceReserveMarketplaceRefund",
      "POST",
      reservationInput,
      staffCookie,
    );
    expect(httpReserved.status).toBe(200);
    expect(httpReserved.body.result).toMatchObject({
      status: "reserved",
      amount: 700,
      currency: "USD",
      duplicate: false,
    });
    const reservationResult = z
      .object({
        id: z.string(),
        status: z.literal("reserved"),
        amount: z.int(),
        currency: z.string(),
        duplicate: z.boolean(),
      })
      .parse(httpReserved.body.result);
    expect(
      await typedResult("tancommerceReserveMarketplaceRefund", reservationInput, staffCookie),
    ).toEqual({ result: { ...reservationResult, duplicate: true } });
    const ledgerId = `refund-ledger-${createHash("sha256").update(checkoutId).digest("hex")}`;
    const ledgerRow = await getAs(systemContext("read persisted marketplace refund"), {
      collection: marketplaceRefundLedgerCollection.name,
      id: ledgerId,
    });
    const ledger = z
      .object({
        orderId: z.string(),
        ledger: z.object({
          entries: z.array(
            z.object({
              requestId: z.string(),
              digest: z.hash("sha256"),
              actor: z.string(),
              allocation: z.object({ amount: z.int(), currency: z.string() }),
            }),
          ),
        }),
      })
      .parse(ledgerRow?.doc);
    expect(ledger.ledger.entries).toHaveLength(1);
    expect(ledger.ledger.entries[0]).toMatchObject({
      requestId,
      actor: "market-admin",
      allocation: { amount: 700, currency: "USD" },
    });

    const refundIdentity = { orderId: checkoutId, requestId };
    const httpStatus = await directResult(
      "tancommerceGetMarketplaceRefund",
      "GET",
      refundIdentity,
      staffCookie,
    );
    expect(httpStatus.status).toBe(200);
    expect(
      await typedResult("tancommerceGetMarketplaceRefund", refundIdentity, staffCookie),
    ).toEqual({
      result: httpStatus.body.result,
    });
    expect(httpStatus.body.result).toMatchObject({
      requestId,
      status: "reserved",
      amount: 700,
      sellerRecovery: [{ sellerId: "seller-a", recovery: 630, commission: 70 }],
      sellerRecoveryStatus: "manual_review_required",
    });

    const requestKey = `refund-${createHash("sha256")
      .update(JSON.stringify([checkoutId, requestId]))
      .digest("hex")}`;
    const dispatchId = `refund-dispatch-${createHash("sha256")
      .update(JSON.stringify([checkoutId, requestId]))
      .digest("hex")}`;
    const now = Date.now();
    await commitDocument(
      marketplaceRefundDispatchCollection.name,
      dispatchId,
      {
        dispatch: {
          ...refundIdentity,
          reservationDigest: ledger.ledger.entries[0].digest,
          actor: "market-admin",
          requestKey,
          amount: 700,
          currency: "USD",
          tokenHash: createHash("sha256").update("refund-transport-token").digest("hex"),
          status: "observed",
          paystack: {
            scope: { marketplace: "market-a", account: "123456", environment: "test" },
            paymentId: "1234567890",
            transactionReference: "paystack-transport-payment",
            paymentAmount: 1200,
            routingDigest: createHash("sha256").update("paystack-routing").digest("hex"),
            refundReference: createHash("sha256").update(requestKey).digest("hex"),
          },
          refundId: "1234567891",
          providerStatus: "processed",
          createdAt: now,
          updatedAt: now,
        },
        published: false,
      },
      { ctx: systemContext("seed confirmed refund transport observation") },
    );

    const httpRestocked = await directResult(
      "tancommerceRestockMarketplaceRefund",
      "POST",
      refundIdentity,
      staffCookie,
    );
    expect(httpRestocked.status).toBe(200);
    expect(httpRestocked.body.result).toEqual({ status: "restocked", duplicate: false });
    expect(
      await typedResult("tancommerceRestockMarketplaceRefund", refundIdentity, staffCookie),
    ).toEqual({ result: { status: "restocked", duplicate: true } });
    expect(
      await getAs(systemContext("verify refunded seller stock restoration"), {
        collection: productVariantCollection.name,
        id: "sand",
      }),
    ).toMatchObject({ doc: { inventory: 1 } });
    expect(
      await getAs(systemContext("verify untouched second seller stock"), {
        collection: productVariantCollection.name,
        id: "slate",
      }),
    ).toMatchObject({ doc: { inventory: 0 } });

    const notice = await typedResult(
      "tancommerceRequestMarketplaceRefundNotice",
      refundIdentity,
      staffCookie,
    );
    expect(notice).toEqual({ result: { status: "pending", duplicate: false } });
    const repeatedNotice = await directResult(
      "tancommerceRequestMarketplaceRefundNotice",
      "POST",
      refundIdentity,
      staffCookie,
    );
    expect(repeatedNotice.status).toBe(200);
    expect(repeatedNotice.body.result).toEqual({ status: "pending", duplicate: true });
    const statusAfterEffects = await typedResult(
      "tancommerceGetMarketplaceRefund",
      refundIdentity,
      staffCookie,
    );
    expect(statusAfterEffects).toMatchObject({
      result: {
        restocked: { actor: "market-admin", at: expect.any(Number) },
        notice: { state: "pending", attempts: 0 },
      },
    });

    const denied = await directResult(
      "tancommerceGetMarketplaceRefund",
      "GET",
      refundIdentity,
      "seller=one",
    );
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(denied.status).toBeLessThan(500);
    expect(denied.body.error).toBeDefined();
    expect(
      await typedResult("tancommerceGetMarketplaceRefund", refundIdentity, "seller=one"),
    ).toEqual(denied.body);
    const finalLedgerRow = await getAs(
      systemContext("verify refund replay left one ledger entry"),
      {
        collection: marketplaceRefundLedgerCollection.name,
        id: ledgerId,
      },
    );
    expect(
      z.object({ ledger: z.object({ entries: z.array(z.unknown()) }) }).parse(finalLedgerRow?.doc)
        .ledger.entries,
    ).toHaveLength(1);
  } finally {
    await closeStore();
    await pool.end();
  }
}, 60_000);

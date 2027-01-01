import { validateCommerceOperatorStatus } from "./commerce-operator-status.ts";
/**
 * `tancommerce` — native commerce plugin for TanStack CMS.
 *
 * Host wiring (target DX):
 *
 * ```ts
 * // cms.definition.ts
 * import { tancommerceDefinition } from 'tancommerce/definition'
 * export const definition = defineCmsDefinition({
 *   collections: [],
 *   plugins: [tancommerceDefinition],
 * })
 *
 * // cms.config.ts
 * import { tancommerce } from 'tancommerce'
 * export const cms = defineCms(definition, {
 *   blockTypes: [],
 *   plugins: [tancommerce()],
 * })
 * ```
 *
 * Secrets: Stripe keys from env (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`).
 * Shopper auth: host BYO via `resolveCartOwner`. CMS staff auth stays separate.
 */

import { definePlugin } from "@tanstack/cms-core";
import {
  cartCollection,
  savedCartItemsCollection,
  checkoutAttemptCollection,
  offlinePaymentReceiptCollection,
  offlinePaymentSettingsCollection,
  storeSettingsCollection,
  taxRateCollection,
  marketplacePolicyCollection,
  marketplaceSellerCollection,
  marketplaceAuditCollection,
  marketplacePrivateNoteCollection,
  marketplaceAuditHoldCollection,
  productStockNotificationCollection,
  orderCollection,
  orderWebhookDeliveryCollection,
  orderWithdrawalCollection,
  commerceWebhookDeliveryCollection,
  webhookSubscriptionsCollection,
  couponCollection,
  productCollection,
  customerCollection,
} from "./collections/index.ts";
import type { GuestOrderRecoveryOptions, TanCommerceOptions } from "./types.ts";
import {
  createTancommerceDefinition,
  tancommerceDefinition,
  TANCOMMERCE_PLUGIN_NAME,
} from "./plugin/definition.ts";
import { createTancommerceRuntime } from "./plugin/runtime.ts";
import type { createScopedPaymentProviderRegistry } from "./payment-provider/registry.ts";
import type { recordStripeMarketplaceSellerRecovery as recordStripeSellerRecovery } from "./marketplace-refund-dispatch.ts";
import type { processPaystackMarketplaceRefund as processPaystackRefund } from "./marketplace-refund-dispatch.ts";
import type { recoverPaystackMarketplaceRefunds as recoverPaystackRefunds } from "./marketplace-refund-dispatch.ts";
import type { processFlutterwaveMarketplaceRefund as processFlutterwaveRefund } from "./marketplace-refund-dispatch.ts";
import type { recoverFlutterwaveMarketplaceRefunds as recoverFlutterwaveRefunds } from "./marketplace-refund-dispatch.ts";
import type { recoverMarketplaceRefundNotices as recoverRefundNotices } from "./marketplace-refund-dispatch.ts";
import type { processMarketplaceRefundNotice as processRefundNotice } from "./marketplace-refund-dispatch.ts";
import type { PaystackDisputeReader } from "./marketplace-disputes.ts";
import type { recoverMarketplaceDisputeAlerts as recoverDisputeAlerts } from "./marketplace-disputes.ts";
import type { AuthorizedDownload, PendingDownloadDelivery } from "./download-entitlements.ts";
import type { processPaystackMarketplaceDisputeEvent as processPaystackDispute } from "./marketplace-disputes.ts";
import type { recoverPaymentExceptionNotifications as recoverPaymentAlerts } from "./payment-exception.ts";
import type { PaymentProviderScope, WebhookVerifyInput } from "./payment-provider/types.ts";
import type { reconcileProviderCheckout } from "./provider-checkout-settlement.ts";
import type { claimStripeSellerMovement } from "./marketplace-stripe-movement.ts";
import type {
  FlutterwaveMarketplaceTransferAdapter,
  FlutterwaveSellerSubjectResolver,
  recoverFlutterwaveMarketplaceOrders as recoverFlutterwaveMovements,
} from "./marketplace-flutterwave-movement.ts";

export function tancommerce(inputOptions: TanCommerceOptions = {}) {
  const bundles = inputOptions.cartBundles;
  if (bundles && (bundles.id !== bundles.pricing.id || bundles.id !== bundles.validation.id)) {
    throw new Error("Bundle pricing and validation must share the bundle extension ID.");
  }
  const options: TanCommerceOptions = bundles
    ? {
        ...inputOptions,
        validationExtensions: [...(inputOptions.validationExtensions ?? []), bundles.validation],
        itemPricingExtensions: [...(inputOptions.itemPricingExtensions ?? []), bundles.pricing],
      }
    : inputOptions;
  const definition =
    options.definition ??
    (options.id ? createTancommerceDefinition({ id: options.id }) : tancommerceDefinition);
  if (options.operatorStatus) {
    validateCommerceOperatorStatus(options.operatorStatus);
  }
  const hasCart = definition.collections?.some(({ name }) => name === cartCollection.name) ?? false;
  if (options.operatorStatus && !hasCart) {
    throw new Error(
      "Commerce operator status requires the checkout-enabled definition and resolveCartOwner.",
    );
  }
  const marketplacePolicyCollections = new Set(
    definition.collections?.map(({ name }) => name) ?? [],
  );
  if (
    options.offlinePayments &&
    (!hasCart ||
      !definition.collections?.some(({ name }) => name === offlinePaymentSettingsCollection.name) ||
      !definition.collections?.some(({ name }) => name === offlinePaymentReceiptCollection.name))
  ) {
    throw new Error(
      "Offline payment operations require the checkout-enabled TanCommerce definition.",
    );
  }
  if (
    options.pointOfSale &&
    (!hasCart ||
      !definition.collections?.some(({ name }) => name === checkoutAttemptCollection.name) ||
      options.marketplace ||
      options.stripeMarketplace ||
      (options.pointOfSale.authorizeStaff !== undefined &&
        typeof options.pointOfSale.authorizeStaff !== "function") ||
      typeof options.pointOfSale.resolveLocation !== "function" ||
      typeof options.pointOfSale.resolveCashCurrency !== "function" ||
      (options.pointOfSale.resolveCustomAmounts !== undefined &&
        typeof options.pointOfSale.resolveCustomAmounts !== "function") ||
      (options.pointOfSale.resolveCouponShopper !== undefined &&
        typeof options.pointOfSale.resolveCouponShopper !== "function") ||
      typeof options.pointOfSale.resolveAdjustments !== "function")
  ) {
    throw new Error(
      "POS quoting requires single-store checkout and server location, cash currency and adjustment resolvers.",
    );
  }
  if (options.orderWithdrawal && (options.marketplace || options.stripeMarketplace)) {
    throw new Error("Order withdrawal intake currently supports single-store checkout only.");
  }
  if (
    options.orderWithdrawal &&
    (!hasCart || !marketplacePolicyCollections.has(orderWithdrawalCollection.name))
  ) {
    throw new Error("Order withdrawal requires the checkout-enabled TanCommerce definition.");
  }
  if (
    options.orderRefunds &&
    (!hasCart || !definition.collections?.some(({ name }) => name === orderCollection.name))
  ) {
    throw new Error("Order refund operations require the checkout-enabled TanCommerce definition.");
  }
  if (
    options.managedWebhooks &&
    (!hasCart ||
      !marketplacePolicyCollections.has(webhookSubscriptionsCollection.name) ||
      !marketplacePolicyCollections.has(commerceWebhookDeliveryCollection.name) ||
      !marketplacePolicyCollections.has(orderCollection.name) ||
      !marketplacePolicyCollections.has(orderWebhookDeliveryCollection.name) ||
      !marketplacePolicyCollections.has(couponCollection.name) ||
      !marketplacePolicyCollections.has(productCollection.name) ||
      (options.managedWebhooks.customerEvents &&
        !marketplacePolicyCollections.has(customerCollection.name)) ||
      options.marketplace ||
      options.stripeMarketplace ||
      options.orderWebhooks ||
      options.commerceWebhooks ||
      typeof options.managedWebhooks.resolveSecret !== "function" ||
      typeof options.managedWebhooks.authorizeDelivery !== "function" ||
      typeof options.managedWebhooks.send !== "function" ||
      typeof options.managedWebhooks.recordAttempt !== "function")
  ) {
    throw new Error(
      "Managed webhooks require single-store checkout, private collections and host authorization, secrets, transport and audit adapters. Do not also configure webhook handlers.",
    );
  }
  if (
    options.commerceWebhooks &&
    (!hasCart ||
      !marketplacePolicyCollections.has(commerceWebhookDeliveryCollection.name) ||
      !marketplacePolicyCollections.has(couponCollection.name) ||
      !marketplacePolicyCollections.has(productCollection.name))
  ) {
    throw new Error(
      "Commerce webhooks require the checkout-enabled definition and delivery collection.",
    );
  }
  if (
    options.commerceWebhooks?.customerEvents &&
    !marketplacePolicyCollections.has(customerCollection.name)
  ) {
    throw new Error(
      "Customer webhooks require the private customer collection in the TanCommerce definition.",
    );
  }
  if (hasCart !== Boolean(options.resolveCartOwner)) {
    throw new Error(
      "Enable cart in the TanCommerce definition and provide resolveCartOwner together.",
    );
  }
  if (
    options.saveForLater &&
    (!hasCart ||
      !marketplacePolicyCollections.has(checkoutAttemptCollection.name) ||
      !options.resolveShopperKind ||
      !definition.collections?.some(({ name }) => name === savedCartItemsCollection.name))
  ) {
    throw new Error(
      "Save for Later requires the checkout-enabled definition, saved items collection and shopper-kind resolver.",
    );
  }
  if (options.shopperAddresses && (!hasCart || !options.resolveShopperKind)) {
    throw new Error(
      "Shopper addresses require a cart-enabled definition, resolveCartOwner, and resolveShopperKind.",
    );
  }
  if (options.shopperLists && (!hasCart || !options.resolveShopperKind)) {
    throw new Error("Shopper lists require a cart-enabled definition and shopper-kind resolver.");
  }
  if (
    options.stockNotifications &&
    (!hasCart || !marketplacePolicyCollections.has(productStockNotificationCollection.name))
  ) {
    throw new Error(
      "Stock notifications require a cart-enabled TanCommerce definition with the private notification collection.",
    );
  }
  if (
    options.marketplace?.policyManagement &&
    (!marketplacePolicyCollections.has(marketplacePolicyCollection.name) ||
      !marketplacePolicyCollections.has(marketplaceSellerCollection.name) ||
      !marketplacePolicyCollections.has(marketplaceAuditCollection.name))
  ) {
    throw new Error(
      "Marketplace policy management requires its private policy, seller, and audit collections.",
    );
  }
  if (
    options.marketplacePrivateNotes &&
    (!marketplacePolicyCollections.has(marketplacePrivateNoteCollection.name) ||
      !marketplacePolicyCollections.has(marketplaceAuditCollection.name))
  ) {
    throw new Error("Marketplace private notes require their private note and audit collections.");
  }
  if (
    options.marketplaceAudit &&
    (!marketplacePolicyCollections.has(marketplaceAuditCollection.name) ||
      !marketplacePolicyCollections.has(marketplaceAuditHoldCollection.name))
  ) {
    throw new Error(
      "Marketplace audit operations require the private marketplace audit collections.",
    );
  }
  if (
    options.marketplaceAudit &&
    options.marketplace?.policyManagement &&
    options.marketplaceAudit.marketplaceId !== options.marketplace.policyManagement.marketplaceId
  ) {
    throw new Error("Marketplace audit and policy configuration must use the same marketplace ID.");
  }
  if (
    (options.marketplace ||
      options.marketplaceAudit ||
      options.marketplaceFulfillment ||
      options.marketplaceRefund ||
      options.marketplaceRecovery ||
      options.marketplaceOnboarding ||
      options.marketplaceSellerView ||
      options.stripeMarketplace) &&
    !marketplacePolicyCollections.has(marketplaceAuditCollection.name)
  ) {
    throw new Error("Marketplace operations require the private marketplace audit collection.");
  }
  return definePlugin({
    definition,
    runtime: createTancommerceRuntime(
      options.resolveCartOwner && {
        name: definition.name,
        resolveOwner: options.resolveCartOwner,
        checkout: definition.collections?.some(
          ({ name }) => name === checkoutAttemptCollection.name,
        ),
        stripeCheckout: options.stripeCheckout,
        resolveShopperKind: options.resolveShopperKind,
        saveForLater: options.saveForLater,
        shopperLists: options.shopperLists,
        shopperAddresses: options.shopperAddresses,
        nativeShippingAddressBook: options.nativeShippingAddressBook,
        authorizeCheckoutRecovery: options.authorizeCheckoutRecovery,
        authorizeGlobalMarketplaceRecovery: options.authorizeGlobalMarketplaceRecovery,
        abandonedCart: options.abandonedCart,
        guestOrderRecovery: options.guestOrderRecovery,
        orderWithdrawal: options.orderWithdrawal,
        reviewRequests: options.reviewRequests,
        stockNotifications: options.stockNotifications,
        cartBundles: options.cartBundles,
        validationExtensions: options.validationExtensions,
        itemPricingExtensions: options.itemPricingExtensions,
        marketplace: options.marketplace,
        marketplaceAudit: options.marketplaceAudit,
        marketplacePrivateNotes: options.marketplacePrivateNotes,
        marketplaceFulfillment: options.marketplaceFulfillment,
        marketplaceRefund: options.marketplaceRefund,
        paymentException: options.paymentException,
        marketplaceRecovery: options.marketplaceRecovery,
        marketplaceSellerView: options.marketplaceSellerView,
        stripeDisputeAlert: options.stripeDisputeAlert,
        marketplaceSellerOrderEmail: options.marketplaceSellerOrderEmail,
        orderAdministration: options.orderAdministration,
        orderWebhooks: options.orderWebhooks,
        commerceWebhooks: options.commerceWebhooks,
        managedWebhooks: options.managedWebhooks,
        operatorStatus: options.operatorStatus,
        orderShipping: options.orderShipping,
        orderRefunds: options.orderRefunds,
        marketplaceOnboarding: options.marketplaceOnboarding,
        marketplaceSellerApplications: options.marketplaceSellerApplications,
        stripePayoutEmail: options.stripePayoutEmail,
        stripeMarketplace: options.stripeMarketplace,
        providerCheckout: options.providerCheckout,
        providerConnectionChecks: options.providerConnectionChecks,
        offlinePayments: options.offlinePayments,
        pointOfSale: options.pointOfSale,
      },
      definition.collections?.some(({ name }) => name === taxRateCollection.name) ?? false,
      definition.collections?.some(({ name }) => name === storeSettingsCollection.name) ?? false,
      (definition.collections?.some(({ name }) => name === "product") ?? false) &&
        (definition.collections?.some(({ name }) => name === "product_variant") ?? false),
    ),
  });
}

export {
  parseTaxRateCsv,
  serializeTaxRateCsv,
  TAX_RATE_CSV_HEADERS,
  TAX_RATE_CSV_MAX_BYTES,
  TAX_RATE_CSV_MAX_ROWS,
} from "./tax-rate-csv.ts";

export {
  formatProductCsvPrice,
  productCsvHeaders,
  serializeProductCsv,
  PRODUCT_CSV_HEADERS,
  PRODUCT_CSV_MAX_BYTES,
  PRODUCT_CSV_MAX_ROWS,
} from "./product-csv.ts";

export { createTancommerceDefinition, tancommerceDefinition, TANCOMMERCE_PLUGIN_NAME };

export { createTancommerceRuntime };
export { projectUcpCart } from "./ucp-cart-projection.ts";
export { projectUcpCatalogProduct } from "./ucp-catalog.ts";
export { searchUcpCatalog } from "./ucp-catalog-search.ts";
export type { AuthorizedUcpCatalogEntry } from "./ucp-catalog-search.ts";
export { lookupUcpCatalog } from "./ucp-catalog-lookup.ts";

export type StripeWebhookOptions = {
  /** Host-owned admission control; identify callers using trusted network context. */
  admit?: (
    request: Request,
  ) =>
    | { allowed: boolean; retryAfterSeconds?: number }
    | Promise<{ allowed: boolean; retryAfterSeconds?: number }>;
};

export type ProviderEventInput = WebhookVerifyInput & {
  /** Registry and scope must come from trusted server configuration. */
  registry: ReturnType<typeof createScopedPaymentProviderRegistry>;
  scope: PaymentProviderScope;
  providerId: string;
};

export type ProviderEventResult =
  | { status: "invalid" | "too_large" }
  | { status: "recorded"; eventId: string; duplicate: boolean };

/** All configuration, including the verifier, must be supplied by the host server. */
export type ProviderPaymentWebhookOptions = {
  registry: ReturnType<typeof createScopedPaymentProviderRegistry>;
  scope: PaymentProviderScope;
  providerId: string;
  signatureHeaderName: string;
  secret: string;
  eventTypes: ReadonlyArray<string>;
  verify: Parameters<typeof reconcileProviderCheckout>[0]["verify"];
  retryAfterMs?: number;
  disputeReader?: PaystackDisputeReader;
  admit?: StripeWebhookOptions["admit"];
};

/** Mount on a server route with the original, unmodified request body. */
export async function handleProviderPaymentWebhook(
  request: Request,
  options: ProviderPaymentWebhookOptions,
): Promise<Response> {
  const { handleProviderPaymentWebhook } = await import("./provider-payment-webhook.ts");
  return handleProviderPaymentWebhook(request, options);
}

/** Run periodically from a trusted server scheduler, paging until nextCursor is null. */
export async function recoverProviderPaymentEvents(
  options: Pick<
    ProviderPaymentWebhookOptions,
    "scope" | "providerId" | "eventTypes" | "verify" | "retryAfterMs" | "disputeReader"
  > & {
    cursor?: string;
    limit?: number;
  },
) {
  const { listProviderEventWork } = await import("./provider-event-work.ts");
  const { processProviderEvent } = await import("./provider-payment-recovery.ts");
  const page = await listProviderEventWork(options);
  const items = [];
  for (const event of page.items) {
    let status: Awaited<ReturnType<typeof processProviderEvent>> | "error";
    try {
      status = await processProviderEvent({ ...options, eventId: event.eventId });
    } catch {
      status = "error";
    }
    items.push({ eventId: event.eventId, status });
  }
  return { items, nextCursor: page.nextCursor };
}

/** Invoke from a trusted server scheduler, with seller identities resolved and locked by the host. */
export async function processStripeMarketplaceSellerMovement(
  input: Parameters<typeof claimStripeSellerMovement>[0],
) {
  const { processStripeMarketplaceSellerMovement } =
    await import("./marketplace-stripe-movement.ts");
  return processStripeMarketplaceSellerMovement(input);
}

/** Trusted server worker: refresh the capability of a seller-bound Stripe account. */
export async function refreshStripeMarketplaceSellerCapability(input: {
  scope: PaymentProviderScope;
  sellerId: string;
  sellerSubject: string;
  currency: string;
}) {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    return { status: "invalid" as const };
  }
  const { refreshStripeSellerCapability } = await import("./marketplace-onboarding.ts");
  return refreshStripeSellerCapability({ ...input, providerId: "stripe", secretKey });
}

/** Trusted worker: bind a Paystack subaccount capability observation to its verified seller. */
export async function refreshPaystackMarketplaceSellerCapability(input: {
  scope: PaymentProviderScope;
  sellerId: string;
  sellerSubject: string;
  currency: string;
  inspect: (value: {
    scope: PaymentProviderScope;
    subaccount: string;
    currency: string;
  }) => Promise<{ status: "active" | "inactive" | "unverified" | "unavailable" }>;
}) {
  const { refreshPaystackSellerCapability } = await import("./marketplace-onboarding.ts");
  return refreshPaystackSellerCapability({ ...input, providerId: "paystack" });
}

/** Trusted host verifier records fresh v4 recipient eligibility for a seller association. */
export async function refreshFlutterwaveMarketplaceSellerCapability(input: {
  scope: PaymentProviderScope;
  sellerId: string;
  sellerSubject: string;
  currency: string;
  inspect: (value: {
    scope: PaymentProviderScope;
    recipientId: string;
    sellerId: string;
    currency: string;
  }) => Promise<boolean>;
}) {
  const { refreshFlutterwaveSellerCapability } = await import("./marketplace-onboarding.ts");
  return refreshFlutterwaveSellerCapability({ ...input, providerId: "flutterwave" });
}

/** Trusted worker processes and reconciles only frozen Flutterwave fulfillment-time seller payouts. */
export async function processFlutterwaveMarketplaceOrder(input: {
  orderId: string;
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const { processFlutterwaveMarketplaceOrder } =
    await import("./marketplace-flutterwave-movement.ts");
  return processFlutterwaveMarketplaceOrder(input);
}

/** Page Flutterwave fulfillment-time seller payouts from a trusted host scheduler. */
export async function recoverFlutterwaveMarketplaceOrders(
  input: Parameters<typeof recoverFlutterwaveMovements>[0],
) {
  const { recoverFlutterwaveMarketplaceOrders } =
    await import("./marketplace-flutterwave-movement.ts");
  return recoverFlutterwaveMarketplaceOrders(input);
}

/** Process all frozen seller shares for a paid order from a trusted server scheduler. */
export async function processStripeMarketplaceOrder(
  input: Omit<Parameters<typeof claimStripeSellerMovement>[0], "sellerId">,
) {
  const { processStripeMarketplaceOrder } = await import("./marketplace-stripe-movement.ts");
  return processStripeMarketplaceOrder(input);
}

/** Process an already-authorized refund from a trusted server worker. */
export async function processStripeMarketplaceRefund(input: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
}) {
  const { processStripeMarketplaceRefund } = await import("./marketplace-refund-dispatch.ts");
  return processStripeMarketplaceRefund(input);
}

/** Record a host-authorized, externally completed Stripe seller reversal. */
export async function recordStripeMarketplaceSellerRecovery(
  input: Omit<Parameters<typeof recordStripeSellerRecovery>[0], "secretKey">,
) {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    return { status: "unavailable" as const };
  }
  const { recordStripeMarketplaceSellerRecovery } =
    await import("./marketplace-refund-dispatch.ts");
  return recordStripeMarketplaceSellerRecovery({ ...input, secretKey });
}

/** Process a staff-authorized Paystack marketplace refund from a trusted server worker. */
export async function processPaystackMarketplaceRefund(
  input: Parameters<typeof processPaystackRefund>[0],
) {
  const { processPaystackMarketplaceRefund } = await import("./marketplace-refund-dispatch.ts");
  return processPaystackMarketplaceRefund(input);
}

/** Page Paystack refund reservations for a trusted server scheduler. */
export async function recoverPaystackMarketplaceRefunds(
  input: Parameters<typeof recoverPaystackRefunds>[0],
) {
  const { recoverPaystackMarketplaceRefunds } = await import("./marketplace-refund-dispatch.ts");
  return recoverPaystackMarketplaceRefunds(input);
}

/** Process a staff-authorized Flutterwave marketplace refund from a trusted server worker. */
export async function processFlutterwaveMarketplaceRefund(
  input: Parameters<typeof processFlutterwaveRefund>[0],
) {
  const { processFlutterwaveMarketplaceRefund } = await import("./marketplace-refund-dispatch.ts");
  return processFlutterwaveMarketplaceRefund(input);
}

/** Page Flutterwave refund reservations for a trusted server scheduler. */
export async function recoverFlutterwaveMarketplaceRefunds(
  input: Parameters<typeof recoverFlutterwaveRefunds>[0],
) {
  const { recoverFlutterwaveMarketplaceRefunds } = await import("./marketplace-refund-dispatch.ts");
  return recoverFlutterwaveMarketplaceRefunds(input);
}

/** Trusted host scheduler for configured dispute alerts; follow the cursor and restart each cycle. */
export async function recoverMarketplaceDisputeAlerts(
  input: Parameters<typeof recoverDisputeAlerts>[0],
) {
  const { recoverMarketplaceDisputeAlerts } = await import("./marketplace-disputes.ts");
  return recoverMarketplaceDisputeAlerts(input);
}

/** Process a signed dispute delivery with account-bound Paystack readback. */
export async function processPaystackMarketplaceDisputeEvent(
  input: Parameters<typeof processPaystackDispute>[0],
) {
  const { processPaystackMarketplaceDisputeEvent } = await import("./marketplace-disputes.ts");
  return processPaystackMarketplaceDisputeEvent(input);
}

/** Deliver a requested confirmed-refund notice through an idempotent host channel. */
export async function processMarketplaceRefundNotice(
  input: Parameters<typeof processRefundNotice>[0],
) {
  const { processMarketplaceRefundNotice } = await import("./marketplace-refund-dispatch.ts");
  return processMarketplaceRefundNotice(input);
}

/** Page requested refund notices for a trusted host scheduler. */
export async function recoverMarketplaceRefundNotices(
  input: Parameters<typeof recoverRefundNotices>[0],
) {
  const { recoverMarketplaceRefundNotices } = await import("./marketplace-refund-dispatch.ts");
  return recoverMarketplaceRefundNotices(input);
}

/** Run scheduled marketplace audit retention from a trusted host worker. */
export async function runMarketplaceAuditRetention(input: {
  marketplaceId: string;
  retentionDays?: number;
  now?: number;
  batchSize?: number;
}) {
  const { runMarketplaceAuditRetention } = await import("./marketplace-audit.ts");
  return runMarketplaceAuditRetention(input);
}

/** Trusted host scheduler: page private payment alerts and deliver through an idempotent channel. */
export async function recoverPaymentExceptionNotifications(
  input: Parameters<typeof recoverPaymentAlerts>[0],
) {
  const { recoverPaymentExceptionNotifications } = await import("./payment-exception.ts");
  return recoverPaymentExceptionNotifications(input);
}

/** Page reserved marketplace refunds from a trusted host scheduler. */
export async function recoverStripeMarketplaceRefunds(input: {
  scope: PaymentProviderScope;
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
}) {
  const { recoverStripeMarketplaceRefunds } = await import("./marketplace-refund-dispatch.ts");
  return recoverStripeMarketplaceRefunds(input);
}

/** Periodically page paid orders from a trusted scheduler, restarting after the last page. */
export async function recoverStripeMarketplaceOrders(
  input: Omit<Parameters<typeof claimStripeSellerMovement>[0], "orderId" | "sellerId"> & {
    cursor?: string;
    limit?: number;
  },
) {
  const { recoverStripeMarketplaceOrders } = await import("./marketplace-stripe-movement.ts");
  return recoverStripeMarketplaceOrders(input);
}

/** Records verified event identity only; hosts must not acknowledge before recovery is wired. */
export async function ingestProviderEvent(input: ProviderEventInput): Promise<ProviderEventResult> {
  const { ingestProviderEvent } = await import("./provider-event.ts");
  return ingestProviderEvent(input);
}

/** Mount on a server route that forwards the original Stripe request body. */
export async function handleStripeCheckoutWebhook(
  request: Request,
  options?: StripeWebhookOptions,
): Promise<Response> {
  const { handleStripeCheckoutWebhook } = await import("./stripe-webhook.ts");
  return handleStripeCheckoutWebhook(request, options);
}

export async function handleGuestOrderRecovery(
  request: Request,
  options: GuestOrderRecoveryOptions,
): Promise<Response> {
  const { handleGuestOrderRecovery } = await import("./guest-order-recovery.ts");
  return handleGuestOrderRecovery(request, options);
}
export { tancommerceCollections } from "./collections/index.ts";
export type {
  AuthorizedDownload,
  PendingDownloadDelivery,
  ShopperDownloadGrant,
} from "./download-entitlements.ts";

/** Authorize one use of a shopper-owned download grant from a host server route. */
export async function authorizeOwnedDownload(
  storeId: string,
  owner: string,
  grantId: string,
): Promise<AuthorizedDownload> {
  const { authorizeOwnedDownload } = await import("./download-entitlements.ts");
  return authorizeOwnedDownload(storeId, owner, grantId);
}

/** Validate an owned download without consuming it while a host resolves private storage. */
export async function prepareOwnedDownloadDelivery(
  storeId: string,
  owner: string,
  grantId: string,
) {
  const { prepareOwnedDownloadDelivery } = await import("./download-entitlements.ts");
  return prepareOwnedDownloadDelivery(storeId, owner, grantId);
}

/** Consume a prepared download after the host has successfully resolved private storage. */
export async function consumeOwnedDownloadDelivery(
  storeId: string,
  owner: string,
  grantId: string,
  expectedDownloadCount: number,
) {
  const { consumeOwnedDownloadDelivery } = await import("./download-entitlements.ts");
  return consumeOwnedDownloadDelivery(storeId, owner, grantId, expectedDownloadCount);
}

export async function prepareRecoveredDownloadDelivery(
  request: Request,
  options: GuestOrderRecoveryOptions,
  grantId: string,
): Promise<PendingDownloadDelivery> {
  const { prepareRecoveredDownloadDelivery } = await import("./download-entitlements.ts");
  return prepareRecoveredDownloadDelivery(request, options, grantId);
}

export async function consumeRecoveredDownloadDelivery(
  storeId: string,
  request: Request,
  options: GuestOrderRecoveryOptions,
  grantId: string,
  expectedDownloadCount: number,
): Promise<AuthorizedDownload> {
  const { consumeRecoveredDownloadDelivery } = await import("./download-entitlements.ts");
  return consumeRecoveredDownloadDelivery(
    storeId,
    request,
    options,
    grantId,
    expectedDownloadCount,
  );
}

export {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "./access.ts";

export type { Money } from "./money.ts";
export type {
  LineTaxCalculation,
  LineTaxRate,
  RegularLineTaxCalculation,
  SingleRateTaxCalculation,
  TaxPriceBasis,
} from "./tax.ts";
export type { MatchedTaxRate, TaxDestination, TaxRateCandidate } from "./tax-rates.ts";
export type { CheckoutOps } from "./cart.ts";
export type { CheckoutRecoveryOps } from "./checkout-recovery-ops.ts";
export {
  add,
  assertSameCurrency,
  equals,
  formatMoney,
  isZero,
  money,
  multiply,
  subtract,
  sum,
  zero,
} from "./money.ts";
export { calculateLineTax, calculateRegularLineTax, calculateSingleRateTax } from "./tax.ts";
export { calculateCheckoutTax } from "./tax-checkout.ts";
export { displayCatalogTaxPrice } from "./tax-price-display.ts";
export { loadPublishedProductTaxProfiles } from "./catalog-tax-profile.server.ts";
export type { PublishedProductTaxProfile } from "./catalog-tax-profile.server.ts";
export type {
  CheckoutShippingTaxClass,
  CheckoutTaxCalculation,
  CheckoutTaxItem,
  CheckoutTaxRounding,
} from "./tax-checkout.ts";
export { matchShippingTaxRates, matchTaxRates } from "./tax-rates.ts";
export { loadPublishedTaxRateCandidates } from "./tax-rates.server.ts";
export { loadPublishedTaxClassSlugs } from "./tax-classes.server.ts";
export { loadTaxClassRegistry } from "./tax-classes.server.ts";
export {
  loadStoreShippingTaxClassPolicy,
  STORE_SHIPPING_TAX_CLASS_SETTING_ID,
  STORE_SHIPPING_TAX_CLASS_SETTING_KEY,
} from "./shipping-tax-class.server.ts";
export type { StoreShippingTaxClassPolicy } from "./shipping-tax-class.server.ts";
export {
  loadStoreCheckoutTaxPolicy,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_ID,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
  STORE_SHOP_TAX_ADDRESS_SETTING_ID,
  STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
  STORE_PRICES_INCLUDE_TAX_SETTING_ID,
  STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
  STORE_TAX_TOTAL_DISPLAY_SETTING_ID,
  STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
  STORE_TAX_DISPLAY_SHOP_SETTING_ID,
  STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
  STORE_TAX_DISPLAY_CART_SETTING_ID,
  STORE_TAX_DISPLAY_CART_SETTING_KEY,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
} from "./store-checkout-tax-policy.server.ts";
export type { StoreCheckoutTaxPolicy } from "./store-checkout-tax-policy.server.ts";
export { hasDynamicPriceDisplaySuffix } from "./tax-display.ts";
export type { TaxPriceDisplay, TaxTotalDisplay, TaxPriceSuffix } from "./tax-display.ts";
export { loadStorePriceDisplaySuffix } from "./store-checkout-tax-policy.server.ts";
export { loadPublishedTaxRateDisplayNames } from "./tax-rates.server.ts";
export type { ShippingZoneCandidate, ShippingZoneDestination } from "./shipping-zones.ts";
export type { ShippingZoneLocation } from "./shipping-zone-schema.ts";
export {
  loadShippingZoneCities,
  loadShippingZones,
  resolveShippingZone,
} from "./shipping-zones.ts";
export type { ShippingMethodCandidate } from "./shipping-methods.ts";
export { loadShippingMethodsForZone } from "./shipping-methods.ts";
export { calculateFlatRateShippingAmount } from "./shipping-class-cost.ts";
export type { FlatRateShippingClassSettings, ShippingClassCost } from "./shipping-class-cost.ts";

export type {
  Cart,
  CartItem,
  CheckoutAdjustmentItem,
  CheckoutCouponPricingInput,
  CheckoutCouponPricingResolution,
  CheckoutCouponPricingResolver,
  CheckoutQuote,
  CheckoutDestination,
  CheckoutAdjustments,
  CheckoutAdjustmentResolution,
  CheckoutFee,
  CheckoutTaxBreakdown,
  CommerceProductCsvExtension,
  CommerceValidationExtension,
  CommerceItemPricingExtension,
  CommerceItemConfiguration,
  ConfirmedCheckout,
  GuestOrderRecoveryOptions,
  OrderWithdrawalConfig,
  MarketplaceCheckoutConfig,
  MarketplaceAuditConfig,
  MarketplacePrivateNotesConfig,
  MarketplacePolicy,
  MarketplacePolicyManagementConfig,
  MarketplacePolicyValues,
  MarketplaceSeller,
  MarketplaceSellerProviderAccount,
  MarketplaceFulfillmentConfig,
  MarketplaceRefundConfig,
  PaymentExceptionConfig,
  MarketplaceRecoveryConfig,
  MarketplaceSellerOrderEmailOptions,
  MarketplaceSellerViewConfig,
  OrderAdministrationConfig,
  OrderLineDescription,
  HistoricalPaidMigrationGrant,
  HistoricalPaidDiscount,
  HistoricalPaidRefund,
  OrderRefundConfig,
  MarketplaceRefundSelection,
  MarketplaceOnboardingConfig,
  StripePayoutEmailOptions,
  StripeMarketplaceOptions,
  ProviderCheckoutOptions,
  ProviderCheckoutRouteOptions,
  ProviderConnectionChecksConfig,
  ProductReviewRequestOptions,
  OrderStatus,
  OfflinePaymentMethod,
  OfflinePaymentStaffAction,
  OfflinePaymentStaffAuthorizationInput,
  OfflinePaymentsConfig,
  PointOfSaleOptions,
  PosStaffAction,
  PaymentStatus,
  ProductStockNotificationOptions,
  ShopperAddress,
  ShopperAddressBook,
  ShopperAddressKind,
  ProductType,
  ProductTaxStatus,
  ResolveCartOwner,
  StripeCheckoutOptions,
  StripeCheckoutTaxOptions,
  SubscriptionStatus,
  TanCommerceOptions,
} from "./types.ts";

export {
  shopperAddressBookSchema,
  shopperAddressKindSchema,
  shopperAddressSchema,
} from "./shopper-address.ts";
export type { MailAdapter, MailAdapterFactory, MailMessage } from "./mail.ts";
export type { FlutterwaveMarketplaceTransferAdapter } from "./marketplace-flutterwave-movement.ts";
export {
  getMailAdapter,
  noopMailAdapter,
  sendMail,
  setMailAdapter,
  withStoreMailIdentity,
} from "./mail.ts";

export type {
  ChargeInput,
  ChargeResult,
  CheckoutFeature,
  CheckoutRequirements,
  CheckoutSupport,
  HostedCheckoutInput,
  HostedCheckoutAttemptOutcome,
  HostedCheckoutResult,
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderId,
  PaymentProviderScope,
  MarketplaceRoutingRequirement,
  RefundInput,
  RefundResult,
  ScopedPaymentProvider,
  WebhookEvent,
  WebhookVerifyInput,
} from "./payment-provider/types.ts";

export { handleShipmentWebhook } from "./order-shipping.ts";
export { loadCatalogSelection, replaceUcpCartItems } from "./cart-store.ts";
export { sendAbandonedCartReminders } from "./abandoned-cart.ts";
export type { AbandonedCartOptions } from "./abandoned-cart.ts";

export {
  startStripeSubscription,
  handleStripeSubscriptionWebhook,
} from "./stripe-subscriptions.ts";
export type { StripeSubscriptionWebhookOptions } from "./stripe-subscriptions.ts";
export {
  createStripeBillingReconciler,
  createStorefrontStripeBilling,
  startStorefrontStripeSubscription,
} from "./stripe-billing-store.ts";
export type {
  StripeSubscriptionReminderGroup,
  StripeSubscriptionReminderPolicy,
} from "./stripe-subscription-reminders.ts";

export { evaluateStoreVisibility, loadStoreVisibility } from "./store-visibility.ts";
export type { StoreVisibility } from "./store-visibility.ts";
export type { OrderWebhookOptions, OrderWebhookTopic } from "./order-webhooks.ts";
export type { CommerceWebhookOptions, CommerceWebhookTopic } from "./commerce-webhooks.ts";
export { createOrderWebhookTransport } from "./webhook-transport.ts";

export { planOrderRetention, orderRetentionPolicySchema } from "./order-retention.ts";
export type { OrderRetentionPolicy } from "./order-retention.ts";
export { previewShopperSavedDataClear, clearShopperSavedData } from "./shopper-data-clear.ts";
export type {
  ShopperSavedDataClearAuthorization,
  ShopperSavedDataClearSubject,
} from "./shopper-data-clear.ts";
export { loadOrderRetentionPolicy } from "./order-retention.server.ts";
export { previewOrderTrashRetention, trashOrderForRetention } from "./order-trash-retention.ts";
export type {
  OrderTrashRetentionAuthorization,
  OrderTrashRetentionSubject,
} from "./order-trash-retention.ts";
export {
  previewOrderContactRetention,
  redactOrderContactForRetention,
} from "./order-contact-retention.ts";
export type {
  OrderContactRetentionAuthorization,
  OrderContactRetentionSubject,
} from "./order-contact-retention.ts";

export { getUcpProductDetail } from "./ucp-product-detail.ts";
export { executeUcpMutation } from "./ucp-replay.ts";
export type { UcpReplayRequest, UcpReplayResponse } from "./ucp-replay.ts";
export type { UcpProductDetailEntry } from "./ucp-product-detail.ts";
export { negotiateUcpCapabilities } from "./ucp-negotiation.ts";

export { createGudLetterNewsletterSubscriber } from "./newsletter-gudletter.ts";
export type { GudLetterNewsletterOptions } from "./newsletter-gudletter.ts";
export { createNewsletterSignupHandler, createNewsletterWebhookSubscriber } from "./newsletter.ts";
export type { NewsletterSignupOptions } from "./newsletter.ts";

export { buildUcpDiscoveryProfile } from "./ucp-discovery.ts";

export type { ManagedWebhooksOptions, ManagedWebhookTopic } from "./managed-webhooks.ts";
export type { CommerceOperatorStatusOptions } from "./commerce-operator-status.ts";

export type { CommerceCartBundleExtension } from "./types.ts";

export { readAuthorizedOrderLineConfiguration } from "./order-administration.ts";

export type { VendorFixedCommission } from "./marketplace-commission.ts";

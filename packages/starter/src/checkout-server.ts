import { configureNewsletter } from "./newsletter.server.ts";
import type { StorefrontNewsletterOptions } from "./newsletter.server.ts";
import { configureStaffCustomers } from "./staff-customers.server.ts";
import type { StaffCustomerDirectory } from "./staff-customers.server.ts";
import { configureProviderSubscriptions } from "./provider-subscriptions.server.ts";
import type { StorefrontProviderSubscriptions } from "./provider-subscriptions.server.ts";
import { configureStripeBilling } from "./stripe-billing.server.ts";
import type { StorefrontStripeBillingOptions } from "./stripe-billing.server.ts";
import { configureShipmentWebhooks } from "./shipment-webhooks.server.ts";
import { defineCms, definePlugin, hasPermission } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import type { CmsAuthConfig, CmsConfig } from "@tanstack/cms-core";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import type { TanCommerceOptions } from "tancommerce";
import { setMailAdapter, withStoreMailIdentity } from "tancommerce";
import type { MailAdapter } from "tancommerce";
import { commerce, definition, theme } from "./cms.definition.ts";
import { abandonedCartOptions, recoveryOptions, siteOrigin } from "./checkout-host.ts";
import { configureProductAddOns } from "./product-add-ons.server.ts";
import { configureQuantityGuidance } from "./quantity-guidance.server.ts";
import { configureSellerEnrollment } from "./seller-enrollment.server.ts";
import type { SellerEnrollmentOptions } from "./seller-enrollment.server.ts";
import { configureShopperIdentity, getShopperKind, getShopperOwner } from "./shopper-session.ts";
import { staffCheckoutDefinition } from "./staff-checkout.definition.ts";
import { configureProviderWebhooks } from "./provider-webhooks.server.ts";
import type { StarterProviderWebhooks } from "./provider-webhooks.server.ts";

export {
  createCmsPosCustomAmountResolver,
  createCmsCheckoutTaxResolver,
  createCmsCheckoutTaxResolvers,
  createCmsMinMaxOrderValueResolver,
} from "./checkout-tax.server.ts";
export type {
  CmsCheckoutCouponPricingInput,
  CmsCheckoutTaxResolverInput,
  CmsCheckoutTaxResolverOptions,
  CmsCheckoutTaxStorage,
} from "./checkout-tax.server.ts";

let stockNotificationsConfigured = false;
let orderWithdrawalConfigured = false;

export function authorizeStarterOfflinePayments({
  session,
  action,
}: Parameters<NonNullable<TanCommerceOptions["offlinePayments"]>["authorize"]>[0]) {
  const changesPaymentState =
    action === "record_receipt" ||
    action === "record_collection" ||
    action === "request_refund" ||
    action === "cancel_order";
  return hasPermission(session, changesPaymentState ? "content.publish" : "content.write");
}

export function createStorefrontCms(options: {
  dataDir: string;
  connectionString?: string;
  migrationConnectionString?: string;
  auth?: CmsAuthConfig;
  /** Resolve a stable authenticated shopper owner; null keeps signed guest checkout available. */
  resolveShopperOwner?: TanCommerceOptions["resolveCartOwner"];
  /** Optional commerce extension CMS plugins and matching server validation. */
  commercePlugins?: CmsConfig["plugins"];
  validationExtensions?: TanCommerceOptions["validationExtensions"];
  itemPricingExtensions?: TanCommerceOptions["itemPricingExtensions"];
  cartBundles?: TanCommerceOptions["cartBundles"];
  /** Optional host-owned billing and shipping address persistence for signed-in shoppers. */
  shopperAddresses?: TanCommerceOptions["shopperAddresses"];
  nativeShippingAddressBook?: boolean;
  /** Enable account-scoped Save for Later controls. */
  saveForLater?: boolean;
  shopperLists?: boolean;
  /** Optional server-side email transport for recovery, order notes, and review requests. */
  mailAdapter?: MailAdapter;
  newsletter?: StorefrontNewsletterOptions;
  /** Host admission control for public stock-notification sign-ups. */
  stockNotifications?: Pick<NonNullable<TanCommerceOptions["stockNotifications"]>, "admit">;
  dev?: boolean;
  /** Host-owned CMS event dispatch configuration. Manual mode requires a dispatch worker. */
  events?: CmsConfig["events"];
  roles?: CmsConfig["roles"];
  authorizeCheckoutRecovery?: TanCommerceOptions["authorizeCheckoutRecovery"];
  /** Optional server-only provider routes. Never populate this from shopper input. */
  providerCheckout?: TanCommerceOptions["providerCheckout"];
  /** Optional host staff grant for private offline payment settings and receipt operations. */
  offlinePayments?: TanCommerceOptions["offlinePayments"];
  /** Optional host-owned server checkout pricing, including trusted shipping and tax inputs. */
  stripeCheckoutTax?: NonNullable<TanCommerceOptions["stripeCheckout"]>["stripeTax"];
  resolveCheckoutCouponPricing?: NonNullable<
    NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveCouponPricing"]
  >;
  resolveCheckoutAdjustments?: NonNullable<
    NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]
  >;
  /** Map the host-resolved shopper owner to an existing Stripe Customer in the configured account. */
  resolveStripeCustomerId?: NonNullable<
    NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveStripeCustomerId"]
  >;
  /** Optional server-only connection probes; each request requires the host staff grant. */
  providerConnectionChecks?: TanCommerceOptions["providerConnectionChecks"];
  /** Optional host-owned marketplace policy and seller account checks. */
  marketplace?: TanCommerceOptions["marketplace"];
  marketplaceAudit?: TanCommerceOptions["marketplaceAudit"];
  marketplaceOnboarding?: TanCommerceOptions["marketplaceOnboarding"];
  marketplaceSellerApplications?: TanCommerceOptions["marketplaceSellerApplications"];
  sellerEnrollment?: SellerEnrollmentOptions;
  stripePayoutEmail?: TanCommerceOptions["stripePayoutEmail"];
  marketplaceFulfillment?: TanCommerceOptions["marketplaceFulfillment"];
  marketplaceRefund?: TanCommerceOptions["marketplaceRefund"];
  marketplaceRecovery?: TanCommerceOptions["marketplaceRecovery"];
  marketplaceSellerView?: TanCommerceOptions["marketplaceSellerView"];
  marketplaceSellerOrderEmail?: TanCommerceOptions["marketplaceSellerOrderEmail"];
  /** Optional host tenant filter and order-level staff grant for staff order operations. */
  orderAdministration?: TanCommerceOptions["orderAdministration"];
  orderShipping?: TanCommerceOptions["orderShipping"];
  shipmentWebhookSecrets?: Partial<Record<"chowdeck-relay" | "fez-delivery", string>>;
  /** Optional host admission and staff grants for single-store withdrawal intake. */
  orderWithdrawal?: TanCommerceOptions["orderWithdrawal"];
  /** Host grant for single-store manual and Stripe refunds, rechecked in storage transactions. */
  orderRefunds?: TanCommerceOptions["orderRefunds"];
  stripeMarketplace?: TanCommerceOptions["stripeMarketplace"];
  paymentException?: TanCommerceOptions["paymentException"];
  providerWebhooks?: StarterProviderWebhooks;
  stripeBilling?: StorefrontStripeBillingOptions;
  providerSubscriptions?: StorefrontProviderSubscriptions;
  /** Optional verified private customer directory for staff. */
  staffCustomers?: StaffCustomerDirectory;
}) {
  const commercePlugins = options.commercePlugins ?? [];
  const validationExtensions = options.validationExtensions ?? [];
  const hasMinMaxPlugin = commercePlugins.some(
    (plugin) => plugin.name === "tancommerce-min-max-quantity",
  );
  const hasMinMaxValidation = validationExtensions.some(
    (extension) => extension.id === "tancommerce-min-max-quantity",
  );
  if (hasMinMaxPlugin !== hasMinMaxValidation) {
    throw new Error("Min/Max requires both its CMS plugin and validation extension.");
  }
  const hasAddOnsPlugin = commercePlugins.some(
    (plugin) => plugin.name === "tancommerce-product-add-ons",
  );
  const hasAddOnsPricing =
    options.itemPricingExtensions?.some((extension) => extension.id === "product-add-ons") === true;
  if (hasAddOnsPlugin !== hasAddOnsPricing) {
    throw new Error("Product Add-Ons requires both its CMS plugin and pricing extension.");
  }
  const hasBundlesPlugin = commercePlugins.some(
    (plugin) => plugin.name === "tancommerce-product-bundles",
  );
  if (hasBundlesPlugin !== Boolean(options.cartBundles)) {
    throw new Error("Product Bundles requires both its CMS plugin and checkout integration.");
  }
  configureProductAddOns(hasAddOnsPlugin && hasAddOnsPricing);
  configureQuantityGuidance(hasMinMaxPlugin && hasMinMaxValidation);
  const activeDefinition = commercePlugins.length
    ? defineCmsDefinition({
        collections: [],
        admin: { basePath: "/admin" },
        plugins: [
          commerce,
          staffCheckoutDefinition,
          ...commercePlugins.map((plugin) => plugin.definition ?? plugin),
        ],
      })
    : definition;
  configureShopperIdentity(options.resolveShopperOwner);
  configureSellerEnrollment(
    options.marketplaceSellerApplications ? options.sellerEnrollment : undefined,
  );
  configureProviderWebhooks(options.providerWebhooks);
  configureStripeBilling(options.stripeBilling);
  configureProviderSubscriptions(options.providerSubscriptions);
  configureStaffCustomers(options.staffCustomers);
  configureShipmentWebhooks(options.orderShipping, options.shipmentWebhookSecrets);
  if (options.mailAdapter) {
    setMailAdapter(withStoreMailIdentity(options.mailAdapter));
  }
  const origin = siteOrigin();
  configureNewsletter(origin, options.newsletter);
  orderWithdrawalConfigured = Boolean(options.orderWithdrawal);
  stockNotificationsConfigured = Boolean(
    origin && options.stockNotifications && options.mailAdapter,
  );
  return defineCms(activeDefinition, {
    dataDir: options.dataDir,
    auth: options.auth,
    dev: options.dev,
    events: options.events,
    roles: options.roles,
    security: origin ? { allowedOrigins: [origin] } : undefined,
    blockTypes: [],
    plugins: [
      tancommerce({
        definition: commerce,
        resolveCartOwner: getShopperOwner,
        validationExtensions,
        itemPricingExtensions: options.itemPricingExtensions,
        cartBundles: options.cartBundles,
        resolveShopperKind: getShopperKind,
        shopperAddresses: options.shopperAddresses,
        nativeShippingAddressBook: options.nativeShippingAddressBook,
        saveForLater: options.saveForLater,
        shopperLists: options.shopperLists,
        authorizeCheckoutRecovery: options.authorizeCheckoutRecovery,
        providerCheckout: options.providerCheckout,
        offlinePayments: options.offlinePayments,
        providerConnectionChecks: options.providerConnectionChecks,
        marketplace: options.marketplace,
        marketplaceAudit: options.marketplaceAudit,
        marketplaceOnboarding: options.marketplaceOnboarding,
        marketplaceSellerApplications: options.marketplaceSellerApplications,
        stripePayoutEmail: options.stripePayoutEmail,
        marketplaceFulfillment: options.marketplaceFulfillment,
        marketplaceRefund: options.marketplaceRefund,
        marketplaceRecovery: options.marketplaceRecovery,
        marketplaceSellerView: options.marketplaceSellerView,
        marketplaceSellerOrderEmail: options.marketplaceSellerOrderEmail,
        orderAdministration: options.orderAdministration,
        orderShipping: options.orderShipping,
        orderWithdrawal: options.orderWithdrawal,
        orderRefunds: options.orderRefunds,
        stripeMarketplace: options.stripeMarketplace,
        paymentException: options.paymentException,
        stripeCheckout: origin
          ? {
              successUrl: origin + "/checkout/result",
              cancelUrl: origin + "/checkout/result",
              ...(options.stripeCheckoutTax ? { stripeTax: options.stripeCheckoutTax } : null),
              ...(options.resolveCheckoutCouponPricing
                ? { resolveCouponPricing: options.resolveCheckoutCouponPricing }
                : null),
              ...(options.resolveCheckoutAdjustments
                ? { resolveAdjustments: options.resolveCheckoutAdjustments }
                : null),
              ...(options.resolveStripeCustomerId
                ? { resolveStripeCustomerId: options.resolveStripeCustomerId }
                : null),
            }
          : undefined,
        abandonedCart: abandonedCartOptions(),
        guestOrderRecovery: recoveryOptions(),
        reviewRequests: origin
          ? {
              urlForToken: (token) =>
                new URL(`/review-order#${encodeURIComponent(token)}`, origin).toString(),
            }
          : undefined,
        stockNotifications:
          stockNotificationsConfigured && options.stockNotifications
            ? {
                admit: options.stockNotifications.admit,
                urlForToken: (token, _storeId, action) =>
                  new URL(
                    `/stock-notifications?action=${action}#${encodeURIComponent(token)}`,
                    origin,
                  ).toString(),
              }
            : undefined,
      }),
      definePlugin({ definition: staffCheckoutDefinition, runtime: {} }),
      ...commercePlugins,
    ],
    storage: options.connectionString
      ? createPostgresStorage({
          connectionString: options.connectionString,
          migrationConnectionString: options.migrationConnectionString,
        })
      : createPgliteStorage,
    theme,
  });
}

export function hasStorefrontStockNotifications() {
  return stockNotificationsConfigured;
}

export function hasStorefrontOrderWithdrawal() {
  return orderWithdrawalConfigured;
}

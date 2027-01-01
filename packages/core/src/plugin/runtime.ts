import { storeSetupTransferOps } from "../store-setup-transfer-ops.ts";
import { shippingSetupTransferOps } from "../shipping-setup-transfer-ops.ts";
import { managedWebhookOps } from "../managed-webhook-ops.ts";
import { managedWebhookAdapters } from "../managed-webhooks.ts";
import { commerceOperatorStatusOps } from "../commerce-operator-status.ts";
import { stripeDisputeAlertHandler } from "../stripe-dispute-alert.ts";
import { marketplaceSellerApplicationEmailHandler } from "../marketplace-seller-applications.ts";
import { marketplaceSellerOrderEmailHandlers } from "../marketplace-seller-order-email.ts";
import { stripeSellerActivationEmailHandler } from "../marketplace-onboarding.ts";
import { catalogIntegrityRepairOps } from "../catalog-integrity-repair.ts";
import { catalogIntegrityOps } from "../catalog-integrity.ts";
import { catalogReadinessOps } from "../catalog-readiness.ts";
import { posQuoteOps } from "../pos-quote.ts";
import { posHistoryOps } from "../pos-history-ops.ts";
import { posCatalogOps } from "../pos-catalog.ts";
import { cartNavigationOps } from "../cart-navigation-ops.ts";
import { mailIdentityOps } from "../mail-identity-ops.ts";
import { orderRetentionOps } from "../order-retention-ops.ts";
import { checkoutPrivacyNoticeOps } from "../checkout-privacy-notice-ops.ts";
import { registrationPrivacyNoticeOps } from "../registration-privacy-notice-ops.ts";
import { placeholderImageOps } from "../placeholder-image-ops.ts";
import { weightUnitSettingsOps } from "../weight-unit-settings.ts";
import { guestCheckoutSettingsOps } from "../guest-checkout-settings.ts";
import { dimensionUnitSettingsOps } from "../dimension-unit-settings.ts";
import { orderShippingOps } from "../order-shipping.ts";
import { abandonedCartOperations } from "../abandoned-cart.ts";
import { withdrawalEventHandler } from "../order-withdrawal.ts";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsPluginRuntime } from "@tanstack/cms-core";
import { deliverCustomerOrderNote } from "../order-notes.ts";
import { createCartOps } from "../cart.ts";
import { taxClassTransferOps } from "../tax-class-transfer-ops.ts";
import { taxRateCsvOps } from "../tax-rate-csv-ops.ts";
import { productCsvOps } from "../product-csv-ops.ts";
import { variationCsvUpdateOps } from "../variation-csv-update-ops.ts";
import { variationSearchOps } from "../variation-search-ops.ts";
import { productTaxonomyBulkEditOps } from "../product-taxonomy-bulk-edit-ops.ts";
import { productMpnCsvOps } from "../product-mpn-csv-ops.ts";
import { productCsvImportOps } from "../product-csv-import-ops.ts";
import { variableCatalogImportOps } from "../variable-catalog-import-ops.ts";
import { reviewSettingsOps } from "../review-settings-ops.ts";
import { stockDisplaySettingsOps } from "../stock-display.ts";
import { stockAlertSettingsOps, stockAlertEventHandlers } from "../stock-alert.ts";
import { stockReportOps } from "../stock-report.ts";
import { stockHoldSettingsOps } from "../stock-hold.ts";
import { taxSettingsOps } from "../tax-settings-ops.ts";
import { storeCatalogPageSizeOps } from "../catalog-page-size-ops.ts";
import { couponSetupBlueprintOps } from "../coupon-setup-blueprint.ts";
import { paymentSelectionSettingsOps } from "../payment-selection-settings.ts";
import { storeVisibilityOps } from "../store-visibility-ops.ts";
import { sellingCountriesOps } from "../store-selling-countries-ops.ts";
import { storeProfileOps } from "../store-profile-ops.ts";
import { posStoreSettingsOps } from "../pos-store-settings-ops.ts";
import { storeCurrencyPresentationOps } from "../store-currency-presentation-ops.ts";
import { storeCalendarOps } from "../store-calendar-ops.ts";
import { productReviewRequestEventHandlers } from "../review-request.ts";
import { productStockNotificationEventHandlers } from "../stock-notification.ts";
import { customerBackorderEmailEventHandlers } from "../customer-backorder-email.ts";
import { customerOrderConfirmationEventHandlers } from "../customer-order-confirmation.ts";
import { customerOrderRefundEventHandler } from "../customer-order-refund-email.ts";
import { customerOrderCompletedEventHandlers } from "../customer-order-completed-email.ts";
import { productSalesReportCsvExportEventHandlers } from "../order-administration-ops.ts";
import { orderWebhookEventHandlers } from "../order-webhooks.ts";
import { commerceWebhookEventHandlers } from "../commerce-webhooks.ts";
import type { ResolveCartOwner, StripeCheckoutOptions, TanCommerceOptions } from "../types.ts";

/**
 * Runtime surface — ops and event handlers fill in across commerce phases.
 * Money-moving ops must use trusted `commitDocument` and must not stage into
 * the agent review queue. Agents/MCP should not get checkout by default.
 */
export function createTancommerceRuntime(
  cart?: {
    name: string;
    resolveOwner: ResolveCartOwner;
    checkout?: boolean;
    stripeCheckout?: StripeCheckoutOptions;
    resolveShopperKind?: TanCommerceOptions["resolveShopperKind"];
    saveForLater?: boolean;
    shopperLists?: boolean;
    shopperAddresses?: TanCommerceOptions["shopperAddresses"];
    nativeShippingAddressBook?: boolean;
    authorizeCheckoutRecovery?: TanCommerceOptions["authorizeCheckoutRecovery"];
    authorizeGlobalMarketplaceRecovery?: TanCommerceOptions["authorizeGlobalMarketplaceRecovery"];
    abandonedCart?: TanCommerceOptions["abandonedCart"];
    guestOrderRecovery?: TanCommerceOptions["guestOrderRecovery"];
    orderWithdrawal?: TanCommerceOptions["orderWithdrawal"];
    cartBundles?: TanCommerceOptions["cartBundles"];
    validationExtensions?: TanCommerceOptions["validationExtensions"];
    itemPricingExtensions?: TanCommerceOptions["itemPricingExtensions"];
    marketplace?: TanCommerceOptions["marketplace"];
    marketplaceAudit?: TanCommerceOptions["marketplaceAudit"];
    marketplacePrivateNotes?: TanCommerceOptions["marketplacePrivateNotes"];
    marketplaceFulfillment?: TanCommerceOptions["marketplaceFulfillment"];
    marketplaceRefund?: TanCommerceOptions["marketplaceRefund"];
    paymentException?: TanCommerceOptions["paymentException"];
    marketplaceRecovery?: TanCommerceOptions["marketplaceRecovery"];
    marketplaceSellerView?: TanCommerceOptions["marketplaceSellerView"];
    stripeDisputeAlert?: TanCommerceOptions["stripeDisputeAlert"];
    marketplaceSellerOrderEmail?: TanCommerceOptions["marketplaceSellerOrderEmail"];
    orderAdministration?: TanCommerceOptions["orderAdministration"];
    orderWebhooks?: TanCommerceOptions["orderWebhooks"];
    commerceWebhooks?: TanCommerceOptions["commerceWebhooks"];
    managedWebhooks?: TanCommerceOptions["managedWebhooks"];
    operatorStatus?: TanCommerceOptions["operatorStatus"];
    orderShipping?: TanCommerceOptions["orderShipping"];
    orderRefunds?: TanCommerceOptions["orderRefunds"];
    marketplaceOnboarding?: TanCommerceOptions["marketplaceOnboarding"];
    marketplaceSellerApplications?: TanCommerceOptions["marketplaceSellerApplications"];
    stripePayoutEmail?: TanCommerceOptions["stripePayoutEmail"];
    stripeMarketplace?: TanCommerceOptions["stripeMarketplace"];
    providerCheckout?: TanCommerceOptions["providerCheckout"];
    providerConnectionChecks?: TanCommerceOptions["providerConnectionChecks"];
    offlinePayments?: TanCommerceOptions["offlinePayments"];
    pointOfSale?: TanCommerceOptions["pointOfSale"];
    reviewRequests?: TanCommerceOptions["reviewRequests"];
    stockNotifications?: TanCommerceOptions["stockNotifications"];
  },
  taxRates = false,
  reviewSettings = false,
  productCsv = false,
): CmsPluginRuntime {
  const recovery = cart?.guestOrderRecovery;
  const payoutEmail = cart?.stripePayoutEmail;
  const managed = cart?.managedWebhooks
    ? managedWebhookAdapters(cart.name, cart.managedWebhooks)
    : undefined;
  const customerOrderNotesEnabled = Boolean(cart?.orderAdministration);
  const productCsvExtensions = (cart?.validationExtensions ?? []).flatMap((extension) =>
    extension.productCsv ? [extension.productCsv] : [],
  );
  return {
    ops: [
      ...(cart?.managedWebhooks ? managedWebhookOps(cart.name, cart.managedWebhooks) : []),
      ...(cart?.operatorStatus ? commerceOperatorStatusOps(cart.operatorStatus) : []),
      ...(cart
        ? createCartOps(cart.name, cart.resolveOwner, cart.checkout, cart.stripeCheckout, cart)
        : []),
      ...(reviewSettings
        ? [
            ...reviewSettingsOps({
              storeId: cart?.name ?? "",
              reviewRequests: cart?.reviewRequests,
            }),
            ...stockDisplaySettingsOps(),
          ]
        : []),
      ...(cart?.checkout && cart.orderShipping
        ? orderShippingOps(cart.name, cart.orderShipping)
        : []),
      ...(cart?.checkout && cart.abandonedCart
        ? abandonedCartOperations(
            cart.name,
            cart.abandonedCart,
            cart.resolveOwner,
            cart.validationExtensions,
          )
        : []),
      ...(cart || reviewSettings ? storeCatalogPageSizeOps() : []),
      ...(cart?.checkout
        ? [
            ...paymentSelectionSettingsOps(),
            ...guestCheckoutSettingsOps(),
            ...storeSetupTransferOps(),
            ...shippingSetupTransferOps(),
          ]
        : []),
      ...couponSetupBlueprintOps(),
      ...storeProfileOps(),
      ...posStoreSettingsOps(),
      ...posCatalogOps(cart?.pointOfSale),
      ...(cart?.pointOfSale && !cart.marketplace && !cart.stripeMarketplace
        ? [
            ...posQuoteOps(cart.name, cart.pointOfSale, cart.validationExtensions),
            ...posHistoryOps(cart.name, cart.pointOfSale),
          ]
        : []),
      ...mailIdentityOps(),
      ...dimensionUnitSettingsOps(),
      ...placeholderImageOps(),
      ...checkoutPrivacyNoticeOps(),
      ...registrationPrivacyNoticeOps(),
      ...orderRetentionOps(),
      ...(cart ? cartNavigationOps() : []),
      ...weightUnitSettingsOps(),
      ...storeVisibilityOps(),
      ...catalogReadinessOps(),
      ...catalogIntegrityOps(),
      ...catalogIntegrityRepairOps(),
      ...variationSearchOps(),
      ...(cart
        ? [
            ...sellingCountriesOps(),
            ...storeCalendarOps(),
            ...storeCurrencyPresentationOps(),
            ...stockAlertSettingsOps(),
            ...stockHoldSettingsOps(),
            ...stockReportOps(),
          ]
        : []),
      ...(reviewSettings ? taxSettingsOps() : []),
      ...(taxRates ? [...taxRateCsvOps(), ...taxClassTransferOps()] : []),
      ...(productCsv
        ? [
            ...productCsvOps(productCsvExtensions),
            ...productCsvImportOps(productCsvExtensions),
            ...productMpnCsvOps(),
            ...variationCsvUpdateOps(),
            ...productTaxonomyBulkEditOps(),
            ...variableCatalogImportOps(productCsvExtensions),
          ]
        : []),
    ],
    eventHandlers: [
      ...(cart?.checkout && cart.stripeDisputeAlert
        ? [stripeDisputeAlertHandler(cart.name, cart.stripeDisputeAlert)]
        : []),
      ...(cart?.checkout
        ? [
            defineEventHandler({
              id: "tancommerce.stripe-tax-refund",
              on: "tancommerce.stripe-tax.refund-recorded",
              maxAttempts: 10,
              async run({ event }) {
                const { deliverStripeTaxRefund } = await import("../stripe-tax-refund-dispatch.ts");
                await deliverStripeTaxRefund(event.payload);
              },
            }),
          ]
        : []),
      ...(cart?.checkout
        ? [
            defineEventHandler({
              id: "tancommerce.stripe-tax-settlement",
              on: "tancommerce.stripe-tax.payment-captured",
              maxAttempts: 10,
              async run({ event }) {
                const { deliverStripeTaxSettlement } = await import("../stripe-tax-settlement.ts");
                await deliverStripeTaxSettlement(event.payload);
              },
            }),
          ]
        : []),
      ...(cart?.marketplaceOnboarding?.activationEmail
        ? [stripeSellerActivationEmailHandler(cart.marketplaceOnboarding.activationEmail)]
        : []),
      ...(payoutEmail && cart.checkout
        ? [
            defineEventHandler({
              id: `tancommerce.stripe-payout-email.${cart.name}`,
              on: "tancommerce.stripe-connect-payout.paid",
              maxAttempts: 10,
              async run({ event }) {
                const { deliverStripePayoutEmail } = await import("../stripe-connect-payout.ts");
                await deliverStripePayoutEmail(event.payload, payoutEmail);
              },
            }),
          ]
        : []),
      ...(cart && (managed?.order ?? cart.orderWebhooks)
        ? orderWebhookEventHandlers(cart.name, (managed?.order ?? cart.orderWebhooks)!)
        : []),
      ...(cart && (managed?.commerce ?? cart.commerceWebhooks)
        ? commerceWebhookEventHandlers(cart.name, (managed?.commerce ?? cart.commerceWebhooks)!)
        : []),
      ...(cart?.orderWithdrawal ? [withdrawalEventHandler(cart.name, cart.orderWithdrawal)] : []),
      ...(recovery
        ? [
            defineEventHandler({
              id: "tancommerce.guest-order-recovery",
              on: "tancommerce.guest-order-recovery.requested",
              async run({ event }) {
                const { deliverGuestOrderRecovery } = await import("../guest-order-recovery.ts");
                await deliverGuestOrderRecovery(event.payload, recovery);
              },
            }),
          ]
        : []),
      ...(customerOrderNotesEnabled
        ? [
            defineEventHandler({
              id: "tancommerce.order-details-email",
              on: "tancommerce.order-details-email.requested",
              maxAttempts: 10,
              async run({ event }) {
                const { deliverRequestedOrderDetailsEmail } =
                  await import("../order-details-email.ts");
                await deliverRequestedOrderDetailsEmail(event.payload, cart?.name ?? "");
              },
            }),
            defineEventHandler({
              id: "tancommerce.customer-order-note",
              on: "tancommerce.customer-order-note.created",
              maxAttempts: 10,
              async run({ event }) {
                await deliverCustomerOrderNote(event.payload);
              },
            }),
          ]
        : []),
      ...(cart?.reviewRequests
        ? productReviewRequestEventHandlers(cart.name, cart.reviewRequests)
        : []),
      ...(cart?.stockNotifications
        ? productStockNotificationEventHandlers(cart.name, cart.stockNotifications)
        : []),
      ...(cart ? stockAlertEventHandlers(cart.name) : []),
      ...(cart ? customerBackorderEmailEventHandlers(cart.name) : []),
      ...(cart?.orderAdministration
        ? productSalesReportCsvExportEventHandlers(cart.name, cart.orderAdministration)
        : []),
      ...(cart?.marketplaceSellerApplications?.emailNotifications
        ? [marketplaceSellerApplicationEmailHandler(cart.marketplaceSellerApplications)]
        : []),
      ...(cart?.marketplaceSellerOrderEmail && (cart.marketplace || cart.stripeMarketplace)
        ? marketplaceSellerOrderEmailHandlers(cart.name, cart.marketplaceSellerOrderEmail)
        : []),
      ...(cart && !cart.marketplace ? customerOrderConfirmationEventHandlers(cart.name) : []),
      ...(cart?.checkout && !cart.marketplace ? [customerOrderRefundEventHandler(cart.name)] : []),
      ...(cart?.orderAdministration && !cart.marketplace
        ? customerOrderCompletedEventHandlers(cart.name)
        : []),
    ],
    blockTypes: [],
    fieldTypes: [],
  };
}

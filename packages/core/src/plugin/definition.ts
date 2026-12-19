import { definePluginDefinition } from "@tanstack/cms-core/definition";
import {
  cartCollection,
  couponCollection,
  checkoutAttemptCollection,
  guestOrderRecoveryCollections,
  marketplaceFulfillmentLedgerCollection,
  marketplaceSellerMovementCollection,
  marketplaceFlutterwaveMovementCollection,
  marketplaceOnboardingChallengeCollection,
  marketplacePolicyCollection,
  marketplaceSellerCollection,
  marketplaceAuditCollection,
  marketplaceAuditHoldCollection,
  marketplaceSellerAccountCollection,
  marketplaceRefundLedgerCollection,
  marketplaceDisputeCollection,
  marketplaceRefundDispatchCollection,
  orderCollection,
  orderNoteCollection,
  customerOrderNoteCollection,
  customerBackorderDeliveryCollection,
  productReviewRequestCollection,
  productStockNotificationCollection,
  stockAlertDeliveryCollection,
  offlinePaymentSettingsCollection,
  offlinePaymentReceiptCollection,
  paymentConfirmationCollection,
  providerEventCollection,
  paymentExceptionCollection,
  tancommerceCollections,
  shippingZoneCollection,
  shippingMethodCollection,
  taxRateCollection,
} from "../collections/index.ts";

export const TANCOMMERCE_PLUGIN_NAME = "tancommerce";

export const tancommerceDefinition = definePluginDefinition({
  name: TANCOMMERCE_PLUGIN_NAME,
  collections: tancommerceCollections,
});

export function createTancommerceDefinition(options: { id?: string; cart?: boolean } = {}) {
  return definePluginDefinition({
    name: options.id ?? TANCOMMERCE_PLUGIN_NAME,
    collections: options.cart
      ? ([
          ...tancommerceCollections,
          couponCollection,
          shippingZoneCollection,
          shippingMethodCollection,
          taxRateCollection,
          cartCollection,
          checkoutAttemptCollection,
          orderCollection,
          orderNoteCollection,
          customerOrderNoteCollection,
          customerBackorderDeliveryCollection,
          productReviewRequestCollection,
          productStockNotificationCollection,
          stockAlertDeliveryCollection,
          offlinePaymentSettingsCollection,
          offlinePaymentReceiptCollection,
          ...guestOrderRecoveryCollections,
          paymentConfirmationCollection,
          providerEventCollection,
          paymentExceptionCollection,
          marketplaceRefundLedgerCollection,
          marketplaceDisputeCollection,
          marketplaceRefundDispatchCollection,
          marketplaceFulfillmentLedgerCollection,
          marketplaceSellerMovementCollection,
          marketplaceFlutterwaveMovementCollection,
          marketplaceOnboardingChallengeCollection,
          marketplacePolicyCollection,
          marketplaceSellerCollection,
          marketplaceSellerAccountCollection,
          marketplaceAuditCollection,
          marketplaceAuditHoldCollection,
        ] as const)
      : tancommerceCollections,
  });
}

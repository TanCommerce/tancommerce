import type { CmsClient } from "@tanstack/cms-client";
import type { RegisteredOpName } from "@tanstack/cms-core";
import { expectTypeOf, it } from "vite-plus/test";
import type { CheckoutOps } from "../src/index.ts";

declare module "@tanstack/cms-core" {
  interface Register {
    cms: { ops: CheckoutOps };
  }
}

function verifyTypedCalls(client: CmsClient) {
  const quote = client.call("tancommerceGetCheckoutQuote", {});
  const applyCoupon = client.call("tancommerceApplyCoupon", { code: "SAVE10" });
  const removeCoupon = client.call("tancommerceRemoveCoupon", {});
  const setDestination = client.call("tancommerceSetCheckoutDestination", {
    destination: { country: "US", region: "CA", postcode: "94103" },
  });
  const clearDestination = client.call("tancommerceSetCheckoutDestination", {
    destination: null,
  });
  const setBillingDestination = client.call("tancommerceSetCheckoutBillingDestination", {
    destination: { country: "CA", region: "ON", postcode: "M5V 2T6" },
  });
  const clearBillingDestination = client.call("tancommerceSetCheckoutBillingDestination", {
    destination: null,
  });
  const setShippingMethod = client.call("tancommerceSetCheckoutShippingMethod", {
    shippingMethodId: "standard",
  });
  const clearShippingMethod = client.call("tancommerceSetCheckoutShippingMethod", {
    shippingMethodId: null,
  });
  const confirmation = client.call("tancommerceConfirmCheckout", {
    quoteVersion: "review",
    requestId: "request",
  });
  const review = client.call("tancommerceSubmitProductReview", {
    productId: "mug",
    rating: 5,
    title: "Worth the wait",
    body: "Fits well.",
  });
  const orderReviewRequest = client.call("tancommerceGetOrderReviewRequest", {
    token: "A".repeat(43),
  });
  const submitOrderReviews = client.call("tancommerceSubmitOrderReviews", {
    token: "A".repeat(43),
    items: [{ variantId: "mug-sand", rating: 5 }],
    finishRemaining: false,
  });
  const status = client.call("tancommerceGetCheckoutStatus", { checkoutId: "checkout" });
  const orders = client.call("tancommerceListMyOrders", { limit: 25 });
  const order = client.call("tancommerceGetMyOrder", { orderId: "checkout" });
  const addresses = client.call("tancommerceGetMyAddresses", {});
  const saveAddress = client.call("tancommerceSaveMyAddress", {
    kind: "billing",
    address: {
      firstName: "Alex",
      lastName: "Example",
      address1: "1 Market Road",
      city: "Lagos",
      country: "NG",
    },
  });
  const shopperOrderNotes = client.call("tancommerceListMyOrderNotes", {
    orderId: "checkout",
  });
  const shopperDownloads = client.call("tancommerceListMyDownloads", {
    orderId: "checkout",
  });
  const sellerPayouts = client.call("tancommerceListSellerPayouts", {
    limit: 25,
    cursor: "po_previous",
  });
  const start = client.call("tancommerceStartCheckout", {
    checkoutId: "checkout",
    customerEmail: "shopper@example.com",
  });
  const retry = client.call("tancommerceRetryFulfillment", { orderId: "order" });
  const orderNotes = client.call("tancommerceListAdminOrderNotes", { orderId: "order" });
  const addOrderNote = client.call("tancommerceAddAdminOrderNote", {
    orderId: "order",
    requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    note: "Internal note",
  });
  const customerOrderNotes = client.call("tancommerceListAdminCustomerOrderNotes", {
    orderId: "order",
  });
  const comparisonCategories = client.call("tancommerceSearchCategorySalesReportCategories", {
    search: "home",
    selectedCategoryIds: ["home"],
  });
  const comparisonProducts = client.call("tancommerceSearchProductSalesReportProducts", {
    search: "mug",
    selectedProductIds: ["mug"],
  });
  const categorySalesCsv = client.call("tancommerceExportCategorySalesReportCsv", {
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    categoryId: "home",
    sortBy: "category",
    direction: "asc",
  });
  const addCustomerOrderNote = client.call("tancommerceAddAdminCustomerOrderNote", {
    orderId: "order",
    requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    note: "Customer-visible note",
  });
  expectTypeOf(quote).resolves.toHaveProperty("payableAmount");
  expectTypeOf(applyCoupon).resolves.toHaveProperty("couponCode");
  expectTypeOf(removeCoupon).resolves.toHaveProperty("items");
  expectTypeOf(setDestination).resolves.toHaveProperty("checkoutDestination");
  expectTypeOf(clearDestination).resolves.toHaveProperty("items");
  expectTypeOf(setBillingDestination).resolves.toHaveProperty("billingDestination");
  expectTypeOf(clearBillingDestination).resolves.toHaveProperty("items");
  expectTypeOf(setShippingMethod).resolves.toHaveProperty("shippingMethodId");
  expectTypeOf(clearShippingMethod).resolves.toHaveProperty("items");
  expectTypeOf(confirmation).resolves.toHaveProperty("id");
  expectTypeOf(review).resolves.toHaveProperty("verifiedBuyer");
  expectTypeOf(orderReviewRequest).resolves.toHaveProperty("items");
  expectTypeOf(submitOrderReviews).resolves.toHaveProperty("submitted");
  expectTypeOf(status).resolves.toHaveProperty("paymentStatus");
  expectTypeOf(orders).resolves.toHaveProperty("items");
  expectTypeOf(order).resolves.toHaveProperty("orderNumber");
  expectTypeOf(addresses).resolves.toHaveProperty("billing");
  expectTypeOf(saveAddress).resolves.toHaveProperty("saved");
  expectTypeOf(shopperOrderNotes).resolves.toHaveProperty("items");
  expectTypeOf(shopperDownloads).resolves.toHaveProperty("items");
  expectTypeOf(sellerPayouts).resolves.toHaveProperty("status");
  expectTypeOf<Extract<Awaited<typeof sellerPayouts>, { status: "observed" }>>().toHaveProperty(
    "payouts",
  );
  expectTypeOf(start).resolves.toHaveProperty("url");
  expectTypeOf(retry).resolves.toHaveProperty("fulfillmentStatus");
  expectTypeOf(orderNotes).resolves.toHaveProperty("items");
  expectTypeOf(addOrderNote).resolves.toHaveProperty("status");
  expectTypeOf(customerOrderNotes).resolves.toHaveProperty("items");
  expectTypeOf(comparisonCategories).resolves.toHaveProperty("missingSelectedIds");
  expectTypeOf(comparisonProducts).resolves.toHaveProperty("missingSelectedIds");
  expectTypeOf(categorySalesCsv).resolves.toHaveProperty("status");
  expectTypeOf(addCustomerOrderNote).resolves.toHaveProperty("status");
  // @ts-expect-error Checkout confirmation does not accept a shopper-supplied total.
  void client.call("tancommerceConfirmCheckout", {
    quoteVersion: "review",
    requestId: "request",
    total: 1,
  });
  // @ts-expect-error Shipping method selection does not accept a shopper-supplied amount.
  void client.call("tancommerceSetCheckoutShippingMethod", {
    shippingMethodId: "standard",
    amount: 1,
  });
  // @ts-expect-error Fulfillment retry requires an order ID.
  void client.call("tancommerceRetryFulfillment", { checkoutId: "checkout" });
  // @ts-expect-error Seller payout scope is derived from the authenticated host session.
  void client.call("tancommerceListSellerPayouts", { recipientId: "acct_seller" });
  // @ts-expect-error Review moderation state is assigned by TanCommerce.
  void client.call("tancommerceSubmitProductReview", {
    productId: "mug",
    rating: 5,
    body: "Fits well.",
    status: "approved",
  });
}

it("exposes compile-time checkout contracts through the CMS client registration", () => {
  expectTypeOf(verifyTypedCalls).toBeFunction();
  expectTypeOf<RegisteredOpName>().toEqualTypeOf<
    | "tancommerceStartExistingOrderPayment"
    | "tancommerceGetCart"
    | "tancommerceSubmitSellerApplication"
    | "tancommerceGetSellerApplication"
    | "tancommerceListSellerApplicationPayoutCountries"
    | "tancommerceListSellerApplications"
    | "tancommerceDecideSellerApplication"
    | "tancommerceEditCartBundle"
    | "tancommerceAddCartBundle"
    | "tancommerceRemoveCartBundle"
    | "tancommerceSetCartBundleQuantity"
    | "tancommerceAddGroupedCartItems"
    | "tancommerceSetCartItem"
    | "tancommerceSetCartCurrency"
    | "tancommerceSetCheckoutDestination"
    | "tancommerceSetCheckoutBillingDestination"
    | "tancommerceSetCheckoutShippingMethod"
    | "tancommerceApplyCoupon"
    | "tancommerceRemoveCoupon"
    | "tancommerceGetCheckoutQuote"
    | "tancommerceConfirmCheckout"
    | "tancommerceGetMyAddresses"
    | "tancommerceSaveMyAddress"
    | "tancommerceListMyShippingAddresses"
    | "tancommerceSaveMyShippingAddress"
    | "tancommerceDeleteMyShippingAddress"
    | "tancommerceUseMyShippingAddress"
    | "tancommerceSetDefaultShippingAddress"
    | "tancommerceSubmitProductReview"
    | "tancommerceGetOrderReviewRequest"
    | "tancommerceSubmitOrderReviews"
    | "tancommerceRequestStockNotification"
    | "tancommerceActOnStockNotification"
    | "tancommerceStartCheckout"
    | "tancommerceGetCheckoutStatus"
    | "tancommerceExportMyCommerceDataPage"
    | "tancommerceSubmitOrderWithdrawal"
    | "tancommerceListOrderWithdrawals"
    | "tancommerceReviewOrderWithdrawal"
    | "tancommerceListMyOrders"
    | "tancommerceGetMyOrder"
    | "tancommerceListMyOrderNotes"
    | "tancommerceListMyDownloads"
    | "tancommerceListMyDownloadLibrary"
    | "tancommerceCancelCheckout"
    | "tancommerceListCheckoutRecovery"
    | "tancommerceRetryPaymentConfirmation"
    | "tancommerceRetryFulfillment"
    | "tancommerceRecordSellerFulfillment"
    | "tancommerceRevokeSellerFulfillment"
    | "tancommerceReserveMarketplaceRefund"
    | "tancommerceGetMarketplaceRefund"
    | "tancommerceRestockMarketplaceRefund"
    | "tancommerceRequestMarketplaceRefundNotice"
    | "tancommercePreviewMarketplaceRefund"
    | "tancommerceGetPaymentException"
    | "tancommerceListPaymentExceptions"
    | "tancommerceAcknowledgePaymentException"
    | "tancommerceListMarketplaceRecovery"
    | "tancommerceRetryMarketplaceRecovery"
    | "tancommerceGetMarketplaceDispute"
    | "tancommerceListMarketplaceDisputes"
    | "tancommerceAcknowledgeMarketplaceDisputeAlert"
    | "tancommerceGetSellerOrder"
    | "tancommerceListSellerOrders"
    | "tancommerceListSellerCoupons"
    | "tancommerceSaveSellerCoupon"
    | "tancommerceListSellerPayouts"
    | "tancommerceListAdminOrders"
    | "tancommerceGetAdminOrder"
    | "tancommerceGetAdminOrderMigrationEvidence"
    | "tancommerceImportHistoricalPaidOrders"
    | "tancommerceImportHistoricalFeeOrders"
    | "tancommerceImportHistoricalGuestOrders"
    | "tancommerceImportHistoricalAccountOrders"
    | "tancommerceImportHistoricalShippingOrders"
    | "tancommerceImportHistoricalShippingAdjustedOrders"
    | "tancommerceImportHistoricalAdjustedTaxedFeeOrders"
    | "tancommerceImportHistoricalTaxedFeeOrders"
    | "tancommerceImportHistoricalTaxOrders"
    | "tancommerceImportHistoricalDiscountOrders"
    | "tancommerceImportHistoricalDiscountTaxOrders"
    | "tancommerceMarkAdminOrderFulfilled"
    | "tancommerceExportAdminOrderSummaries"
    | "tancommerceExportAdminOrderLines"
    | "tancommerceRequestOrderCsvExport"
    | "tancommerceGetOrderCsvExportJob"
    | "tancommerceDownloadOrderCsvExport"
    | "tancommerceBulkFulfillAdminOrders"
    | "tancommerceBulkSendAdminOrderDetails"
    | "tancommerceBulkCancelUnpaidOfflineOrders"
    | "tancommerceListAdminOrderNotes"
    | "tancommerceAddAdminOrderNote"
    | "tancommerceListAdminCustomerOrderNotes"
    | "tancommerceAddAdminCustomerOrderNote"
    | "tancommerceGetOrderStatusReport"
    | "tancommerceGetOrderRevenueSnapshot"
    | "tancommerceGetOrderProfitReport"
    | "tancommerceGetRevenueReport"
    | "tancommerceGetOrderTaxReport"
    | "tancommerceGetRefundActivityReport"
    | "tancommerceRecordManualOrderRefund"
    | "tancommerceRequestStripeOrderRefund"
    | "tancommerceInviteSellerOnboarding"
    | "tancommerceBeginSellerOnboarding"
    | "tancommerceCompleteSellerOnboarding"
    | "tancommerceListPaymentProviders"
    | "tancommerceStartProviderCheckout"
    | "tancommerceReconcileProviderCheckout"
    | "tancommerceListPaymentProviderConnections"
    | "tancommerceCheckPaymentProviderConnection"
    | "tancommerceListMarketplaceVendorNoteRollup"
    | "tancommerceMigrateMarketplaceVendorNote"
    | "tancommerceListMarketplacePrivateNotes"
    | "tancommerceCreateMarketplacePrivateNote"
    | "tancommerceEditMarketplacePrivateNote"
    | "tancommerceDeleteMarketplacePrivateNote"
    | "tancommerceSolveMarketplaceRedFlag"
    | "tancommerceGetMarketplacePolicy"
    | "tancommerceListMarketplaceAudit"
    | "tancommerceSetMarketplacePolicy"
    | "tancommerceSetMarketplaceSeller"
    | "tancommerceSetMarketplaceAuditHold"
    | "tancommerceReleaseMarketplaceAuditHold"
    | "tancommercePurgeMarketplaceAudit"
    | "tancommerceListOfflinePaymentMethods"
    | "tancommerceCreateOfflineOrder"
    | "tancommerceGetOfflinePaymentOrder"
    | "tancommerceGetOfflinePaymentOrderForStaff"
    | "tancommerceCancelUnpaidOfflineOrder"
    | "tancommerceRecordOfflineReceipt"
    | "tancommerceRecordCodCollection"
    | "tancommerceRequestOfflineRefund"
    | "tancommerceGetOfflinePaymentSettings"
    | "tancommerceSaveOfflinePaymentSettings"
    | "tancommerceGetProductSalesReport"
    | "tancommerceGetCategorySalesReport"
    | "tancommerceSearchCategorySalesReportCategories"
    | "tancommerceSearchProductSalesReportProducts"
    | "tancommerceGetCouponSalesReport"
    | "tancommerceGetCustomerOrdersReport"
    | "tancommerceGetCustomersReport"
    | "tancommerceGetDownloadReport"
    | "tancommerceExportDownloadReportCsv"
    | "tancommerceRequestDownloadReportCsvExport"
    | "tancommerceGetDownloadReportCsvExportJob"
    | "tancommerceDownloadDownloadReportCsvExport"
    | "tancommerceExportProductSalesReportCsv"
    | "tancommerceRequestProductSalesReportCsvExport"
    | "tancommerceGetProductSalesReportCsvExportJob"
    | "tancommerceDownloadProductSalesReportCsvExport"
    | "tancommerceExportCategorySalesReportCsv"
    | "tancommerceRequestCategorySalesReportCsvExport"
    | "tancommerceGetCategorySalesReportCsvExportJob"
    | "tancommerceDownloadCategorySalesReportCsvExport"
    | "tancommerceVoidAdminOrderFulfillment"
    | "tancommerceRecordAdminOrderFulfillment"
    | "tancommerceGetStoreVisibilitySettings"
    | "tancommerceSaveStoreVisibilitySettings"
    | "tancommerceGetSavedCartItems"
    | "tancommerceSaveCartItemForLater"
    | "tancommerceRestoreSavedCartItem"
    | "tancommerceRemoveSavedCartItem"
    | "tancommerceGetMyProductLists"
    | "tancommerceSaveMyProductList"
    | "tancommerceAddSavedProductToCart"
    | "tancommerceAddSavedProductsToCart"
    | "tancommerceAddSavedSelectionsToCart"
    | "tancommerceSetMySavedProductSelection"
    | "tancommerceRenameMyProductList"
    | "tancommerceDeleteMyProductList"
    | "tancommerceUpdateAdminOrderReference"
    | "tancommerceListAdminDownloadGrants"
    | "tancommerceBulkRegenerateAdminDownloadPermissions"
    | "tancommerceRegenerateAdminDownloadPermissions"
    | "tancommerceSendAdminOrderDetails"
    | "tancommerceSetAdminDownloadAccess"
  >();
});

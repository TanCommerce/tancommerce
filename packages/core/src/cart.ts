import { marketplaceSellerCouponOps } from "./marketplace-seller-coupon-ops.ts";
import { marketplaceSellerApplicationOps } from "./marketplace-seller-applications.ts";
import { catalogCurrencies } from "./catalog-currency-prices.ts";
import type { storeVisibilityOps } from "./store-visibility-ops.ts";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsSession } from "@tanstack/cms-core";
import { z } from "zod";
import { checkoutNoteSchema } from "./checkout-note.ts";
import { checkoutDestinationSchema, checkoutShippingStreetSchema } from "./checkout-destination.ts";
import { STAFF_ROLES } from "./access.ts";
import type { ResolveCartOwner, StripeCheckoutOptions, TanCommerceOptions } from "./types.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { itemConfigurationSchema } from "./item-pricing.ts";
import { checkoutRecoveryOps } from "./checkout-recovery-ops.ts";
import { marketplaceFulfillmentOps } from "./marketplace-fulfillment-ops.ts";
import { marketplaceRefundOps } from "./marketplace-refund-ops.ts";
import { marketplaceOnboardingOps } from "./marketplace-onboarding-ops.ts";
import { providerCheckoutOps } from "./provider-checkout-ops.ts";
import { paymentExceptionOps } from "./payment-exception-ops.ts";
import { marketplaceRecoveryOps } from "./marketplace-recovery-ops.ts";
import { marketplaceSellerOrderOps } from "./marketplace-seller-order-ops.ts";
import { marketplaceSellerPayoutOps } from "./marketplace-seller-payout-ops.ts";
import { orderAdministrationOps } from "./order-administration-ops.ts";
import { historicalPaidOrderImportOps } from "./historical-paid-order-import.ts";
import { historicalOrderImportOps } from "./historical-order-import.ts";
import { orderRefundOps } from "./order-refund-ops.ts";
import { stripeOrderRefundOps } from "./order-stripe-refund-ops.ts";
import { providerConnectionOps } from "./provider-connection-ops.ts";
import { marketplacePolicyOps } from "./marketplace-policy-ops.ts";
import { marketplaceAuditOps } from "./marketplace-audit.ts";
import { marketplacePrivateNoteOps } from "./marketplace-private-notes.ts";
import { offlinePaymentOps } from "./offline-payment-ops.ts";
import { orderWithdrawalOps } from "./order-withdrawal.ts";
import { shopperOrderHistoryOps } from "./shopper-order-history-ops.ts";
import { savedCartItemOps } from "./saved-cart-items.ts";
import { shopperProductListOps } from "./shopper-product-list-ops.ts";
import { shopperAddressOps } from "./shopper-address-ops.ts";
import { shopperPrivacyOps } from "./shopper-privacy-ops.ts";
import { productReviewRequestOps } from "./review-request-ops.ts";
import { productStockNotificationOps } from "./stock-notification-ops.ts";

function requireShopperActor(actor: string, session: CmsSession) {
  if (!["api", "human"].includes(actor) || session.agent || session.scope?.apiKeyId) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
}

export function createCartOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  checkout = false,
  stripeCheckout?: StripeCheckoutOptions,
  options: Pick<
    TanCommerceOptions,
    | "resolveShopperKind"
    | "saveForLater"
    | "shopperLists"
    | "shopperAddresses"
    | "nativeShippingAddressBook"
    | "authorizeCheckoutRecovery"
    | "authorizeGlobalMarketplaceRecovery"
    | "cartBundles"
    | "validationExtensions"
    | "itemPricingExtensions"
    | "marketplace"
    | "marketplaceAudit"
    | "marketplacePrivateNotes"
    | "marketplaceFulfillment"
    | "marketplaceRefund"
    | "paymentException"
    | "marketplaceRecovery"
    | "marketplaceSellerView"
    | "orderWithdrawal"
    | "orderAdministration"
    | "orderRefunds"
    | "marketplaceOnboarding"
    | "marketplaceSellerApplications"
    | "stripeMarketplace"
    | "providerCheckout"
    | "providerConnectionChecks"
    | "offlinePayments"
    | "reviewRequests"
    | "stockNotifications"
  > = {},
) {
  async function requireOwner(request: Request | undefined, actor: string, session: CmsSession) {
    requireShopperActor(actor, session);
    const owner = request && (await resolveOwner(request));
    if (!request || !owner?.trim()) {
      throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
    }
    return { owner, request };
  }

  return [
    defineOp({
      name: "tancommerceGetCart",
      method: "GET",
      access: "public",
      description: "Read the current shopper's cart.",
      input: z.strictObject({}),
      async run(_input, { request, actor, session }) {
        const { owner } = await requireOwner(request, actor, session);
        // Keep the storage module out of entry points consumed by the storefront browser.
        const { getCart } = await import("./cart-store.ts");
        return getCart(name, owner);
      },
    }),
    ...(options.cartBundles
      ? [
          defineOp({
            name: "tancommerceAddCartBundle",
            method: "POST",
            access: "public",
            description: "Add a validated bundle and its components to the current cart.",
            input: z.strictObject({
              productId: z.string().min(1).max(200),
              quantity: z.int().min(1).max(1000),
              selection: z.json(),
            }),
            async run(input, { request, actor, session }) {
              const shopper = await requireOwner(request, actor, session);
              const { addCartBundle } = await import("./cart-store.ts");
              return addCartBundle(
                name,
                shopper.owner,
                input,
                shopper.request,
                options.cartBundles!,
                options.validationExtensions,
                options.itemPricingExtensions,
              );
            },
          }),
          defineOp({
            name: "tancommerceSetCartBundleQuantity",
            method: "POST",
            access: "public",
            description: "Reprice and replace a complete bundle at a new quantity.",
            input: z.strictObject({
              variantId: z.string().min(1).max(200),
              quantity: z.int().min(1).max(1000),
            }),
            async run({ variantId, quantity }, { request, actor, session }) {
              const shopper = await requireOwner(request, actor, session);
              const { setCartBundleQuantity } = await import("./cart-store.ts");
              return setCartBundleQuantity(
                name,
                shopper.owner,
                variantId,
                quantity,
                shopper.request,
                options.cartBundles!,
                options.validationExtensions,
                options.itemPricingExtensions,
              );
            },
          }),
          defineOp({
            name: "tancommerceEditCartBundle",
            method: "POST",
            access: "public",
            description: "Replace the selections of an existing cart bundle atomically.",
            input: z.strictObject({
              variantId: z.string().min(1).max(200),
              quantity: z.int().min(1).max(1000),
              selection: z.json(),
            }),
            async run(input, { request, actor, session }) {
              const shopper = await requireOwner(request, actor, session);
              const { editCartBundle } = await import("./cart-store.ts");
              return editCartBundle(
                name,
                shopper.owner,
                input,
                shopper.request,
                options.cartBundles!,
                options.validationExtensions,
                options.itemPricingExtensions,
              );
            },
          }),
          defineOp({
            name: "tancommerceRemoveCartBundle",
            method: "POST",
            access: "public",
            description: "Remove all components of a bundle from the current cart.",
            input: z.strictObject({ variantId: z.string().min(1).max(200) }),
            async run({ variantId }, { request, actor, session }) {
              const shopper = await requireOwner(request, actor, session);
              const { removeCartBundle } = await import("./cart-store.ts");
              return removeCartBundle(
                name,
                shopper.owner,
                variantId,
                shopper.request,
                options.cartBundles!,
              );
            },
          }),
        ]
      : []),
    defineOp({
      name: "tancommerceAddGroupedCartItems",
      method: "POST",
      access: "public",
      description:
        "Add selected simple products from a published group to the current shopper's cart.",
      input: z.strictObject({
        groupId: z.string().min(1).max(200),
        selections: z
          .array(
            z.strictObject({
              variantId: z.string().min(1).max(200),
              quantity: z.int().positive(),
            }),
          )
          .min(1)
          .max(100),
      }),
      async run({ groupId, selections }, { request, actor, session }) {
        const shopper = await requireOwner(request, actor, session);
        const { addGroupedCartItems } = await import("./cart-store.ts");
        return addGroupedCartItems(
          name,
          shopper.owner,
          groupId,
          selections,
          shopper.request,
          options.validationExtensions,
          options.itemPricingExtensions,
        );
      },
    }),
    defineOp({
      name: "tancommerceSetCartCurrency",
      method: "POST",
      access: "public",
      description: "Select a currency and reprice the current shopper's cart.",
      input: z.strictObject({ currency: z.enum(catalogCurrencies) }),
      async run({ currency }, { request, actor, session }) {
        const shopper = await requireOwner(request, actor, session);
        const { setCartCurrency } = await import("./cart-store.ts");
        return setCartCurrency(
          name,
          shopper.owner,
          currency,
          shopper.request,
          options.validationExtensions,
          options.itemPricingExtensions,
        );
      },
    }),
    defineOp({
      name: "tancommerceSetCartItem",
      method: "POST",
      access: "public",
      description: "Set the quantity of a variant in the current shopper's cart.",
      input: z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().nonnegative(),
        attributeTermIds: variationTermIdsSchema.optional(),
        configuration: itemConfigurationSchema.optional(),
      }),
      async run(
        { variantId, quantity, attributeTermIds, configuration },
        { request, actor, session },
      ) {
        const { owner, request: shopperRequest } = await requireOwner(request, actor, session);
        const { setCartItem } = await import("./cart-store.ts");
        return setCartItem(
          name,
          owner,
          variantId,
          quantity,
          shopperRequest,
          options.validationExtensions,
          attributeTermIds,
          options.itemPricingExtensions,
          configuration,
          options.cartBundles,
        );
      },
    }),
    defineOp({
      name: "tancommerceGetCheckoutQuote",
      method: "GET",
      access: "public",
      description: "Recalculate the current shopper's cart from the published catalog.",
      input: z.strictObject({}),
      async run(_input, { request, actor, session }) {
        const shopper = await requireOwner(request, actor, session);
        if (checkout) {
          const { assertGuestCheckoutAllowed } = await import("./guest-checkout-settings.ts");
          await assertGuestCheckoutAllowed(await options.resolveShopperKind?.(shopper.request));
        }
        const { getCheckoutQuote } = await import("./checkout-quote.ts");
        return getCheckoutQuote(name, shopper.owner, {
          request: shopper.request,
          resolveCouponPricing: stripeCheckout?.resolveCouponPricing,
          resolveAdjustments: stripeCheckout?.resolveAdjustments,
          stripeTax: stripeCheckout?.stripeTax,
          validationExtensions: options.validationExtensions,
          itemPricingExtensions: options.itemPricingExtensions,
          marketplace: options.marketplace,
        });
      },
    }),
    ...(checkout
      ? [
          defineOp({
            name: "tancommerceSetCheckoutDestination",
            method: "POST",
            access: "public",
            description: "Set or clear the current shopper's checkout destination.",
            input: z.strictObject({ destination: checkoutDestinationSchema.nullable() }),
            async run({ destination }, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { updateCheckoutDestination } = await import("./cart-store.ts");
              return updateCheckoutDestination(name, owner, destination);
            },
          }),
          defineOp({
            name: "tancommerceSetCheckoutBillingDestination",
            method: "POST",
            access: "public",
            description: "Set or clear the current shopper's billing location for checkout tax.",
            input: z.strictObject({ destination: checkoutDestinationSchema.nullable() }),
            async run({ destination }, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { updateCheckoutBillingDestination } = await import("./cart-store.ts");
              return updateCheckoutBillingDestination(name, owner, destination);
            },
          }),
          defineOp({
            name: "tancommerceSetCheckoutShippingMethod",
            method: "POST",
            access: "public",
            description:
              "Select or clear an enabled shipping method for the current shopper's cart.",
            input: z.strictObject({
              shippingMethodId: z.string().trim().min(1).max(200).nullable(),
            }),
            async run({ shippingMethodId }, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { updateCheckoutShippingMethod } = await import("./cart-store.ts");
              return updateCheckoutShippingMethod(name, owner, shippingMethodId);
            },
          }),
          defineOp({
            name: "tancommerceApplyCoupon",
            method: "POST",
            access: "public",
            description: "Apply a valid private coupon to the current shopper's cart.",
            input: z.strictObject({ code: z.string().min(1).max(128) }),
            async run({ code }, { request, actor, session }) {
              const shopper = await requireOwner(request, actor, session);
              const { applyCouponToCart } = await import("./coupon.ts");
              return applyCouponToCart(name, shopper.owner, code, {
                request: shopper.request,
                resolveCouponPricing: stripeCheckout?.resolveCouponPricing,
                marketplace: options.marketplace,
                itemPricingExtensions: options.itemPricingExtensions,
              });
            },
          }),
          defineOp({
            name: "tancommerceRemoveCoupon",
            method: "POST",
            access: "public",
            description:
              "Remove one coupon from the current shopper's cart, or clear all coupons when no code is supplied.",
            input: z.strictObject({ code: z.string().min(1).max(128).optional() }),
            async run({ code }, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { removeCouponFromCart } = await import("./coupon.ts");
              return removeCouponFromCart(name, owner, code);
            },
          }),
          defineOp({
            name: "tancommerceConfirmCheckout",
            method: "POST",
            access: "public",
            description:
              "Confirm a reviewed quote, reserve stock for payable orders, and complete valid zero-total orders without a payment provider.",
            input: z.strictObject({
              quoteVersion: z.hash("sha256"),
              requestId: z.uuid(),
              customerEmail: z.string().trim().max(254).pipe(z.email()).optional(),
              customerNote: checkoutNoteSchema.optional(),
              shippingStreet: checkoutShippingStreetSchema.optional(),
            }),
            async run(
              { quoteVersion, requestId, customerEmail, customerNote, shippingStreet },
              { request, actor, session },
            ) {
              const shopper = await requireOwner(request, actor, session);
              const { confirmCheckout } = await import("./checkout-store.ts");
              return confirmCheckout(
                name,
                shopper.owner,
                quoteVersion,
                requestId,
                {
                  request: shopper.request,
                  resolveCouponPricing: stripeCheckout?.resolveCouponPricing,
                  resolveAdjustments: stripeCheckout?.resolveAdjustments,
                  stripeTax: stripeCheckout?.stripeTax,
                  validationExtensions: options.validationExtensions,
                  itemPricingExtensions: options.itemPricingExtensions,
                  marketplace: options.marketplace,
                },
                await options.resolveShopperKind?.(shopper.request),
                customerEmail,
                customerNote,
                undefined,
                shippingStreet,
              );
            },
          }),
          defineOp({
            name: "tancommerceSubmitProductReview",
            method: "POST",
            access: "public",
            description:
              "Submit a product review from the current shopper under the store's purchase eligibility policy for staff moderation.",
            input: z.strictObject({
              productId: z.string().trim().min(1).max(200),
              rating: z.int().min(1).max(5).optional(),
              title: z.string().trim().min(1).max(300).optional(),
              body: z.string().trim().min(1).max(10_000),
            }),
            async run(input, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { submitProductReview } = await import("./review-submission.ts");
              return submitProductReview(name, owner, input);
            },
          }),
          defineOp({
            name: "tancommerceStartCheckout",
            method: "POST",
            access: "public",
            description: "Start or resume the verified shopper's confirmed Stripe checkout.",
            input: z.strictObject({
              checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
              customerEmail: z.string().trim().max(254).pipe(z.email()).optional(),
              paymentMethodSelected: z.literal(true).optional(),
            }),
            async run(
              { checkoutId, customerEmail, paymentMethodSelected },
              { request, actor, session },
            ) {
              if (
                !request ||
                !["api", "human"].includes(actor) ||
                session.agent ||
                session.scope?.apiKeyId
              ) {
                throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
              }
              const { owner } = await requireOwner(request, actor, session);
              const { assertGuestCheckoutAllowed } = await import("./guest-checkout-settings.ts");
              await assertGuestCheckoutAllowed(await options.resolveShopperKind?.(request));
              const { assertCheckoutPaymentSelection } =
                await import("./payment-selection-settings.ts");
              await assertCheckoutPaymentSelection(paymentMethodSelected === true);
              const { startConfiguredCheckout } = await import("./checkout-start.ts");
              return startConfiguredCheckout(
                name,
                owner,
                checkoutId,
                request,
                stripeCheckout,
                options.stripeMarketplace,
                customerEmail,
              );
            },
          }),
          defineOp({
            name: "tancommerceGetCheckoutStatus",
            method: "GET",
            access: "public",
            description: "Read the persisted payment and order status for a checkout.",
            input: z.strictObject({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
            async run({ checkoutId }, { request, actor, session }) {
              requireShopperActor(actor, session);
              if (!request) {
                throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
              }
              const staff =
                session.isAuthenticated &&
                !session.scope?.apiKeyId &&
                (!session.scope?.collections || session.scope.collections.includes("order")) &&
                STAFF_ROLES.some((role) => session.user?.role === role);
              const owner = !staff && request ? await resolveOwner(request) : null;
              if (!staff && !owner?.trim()) {
                throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
              }
              const { getCheckoutStatus } = await import("./checkout-settlement.ts");
              return getCheckoutStatus(name, checkoutId, owner, staff);
            },
          }),
          ...shopperOrderHistoryOps(name, resolveOwner, options.resolveShopperKind),
          ...(options.orderWithdrawal ? orderWithdrawalOps(name, options.orderWithdrawal) : []),
          ...shopperAddressOps(
            resolveOwner,
            options.resolveShopperKind,
            options.shopperAddresses,
            options.nativeShippingAddressBook === true ? name : undefined,
          ),
          ...(options.saveForLater
            ? savedCartItemOps(
                name,
                resolveOwner,
                options.resolveShopperKind,
                options.validationExtensions,
                options.itemPricingExtensions,
                options.cartBundles?.id,
              )
            : []),
          ...(options.shopperLists
            ? shopperProductListOps(
                name,
                resolveOwner,
                options.resolveShopperKind,
                options.validationExtensions,
                options.itemPricingExtensions,
              )
            : []),
          ...shopperPrivacyOps(
            name,
            resolveOwner,
            options.resolveShopperKind,
            options.shopperAddresses,
            options.nativeShippingAddressBook,
            options.saveForLater,
          ),
          defineOp({
            name: "tancommerceCancelCheckout",
            method: "POST",
            access: "public",
            description: "Cancel an unpaid checkout owned by the current shopper.",
            input: z.strictObject({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
            async run({ checkoutId }, { request, actor, session }) {
              const { owner } = await requireOwner(request, actor, session);
              const { cancelCheckout } = await import("./checkout-cancellation.ts");
              return cancelCheckout(name, owner, checkoutId);
            },
          }),
          ...checkoutRecoveryOps(options.authorizeCheckoutRecovery, {
            marketplaceEnabled: Boolean(options.marketplace || options.stripeMarketplace),
            authorizeGlobal: options.authorizeGlobalMarketplaceRecovery,
          }),
          ...(options.marketplaceFulfillment
            ? marketplaceFulfillmentOps(options.marketplaceFulfillment)
            : []),
          ...(options.marketplaceRefund ? marketplaceRefundOps(options.marketplaceRefund) : []),
          ...(options.paymentException ? paymentExceptionOps(options.paymentException) : []),
          ...(options.marketplaceRecovery
            ? marketplaceRecoveryOps(options.marketplaceRecovery)
            : []),
          ...(options.marketplaceSellerView
            ? marketplaceSellerOrderOps(options.marketplaceSellerView)
            : []),
          ...(options.marketplaceSellerView?.resolveCouponAccess &&
          options.marketplace?.resolveCouponOwners
            ? marketplaceSellerCouponOps(
                options.marketplaceSellerView.resolveCouponAccess,
                options.marketplace.sellerFreeShipping === true,
              )
            : []),
          ...(options.marketplaceSellerView?.resolvePayoutAccess
            ? marketplaceSellerPayoutOps(options.marketplaceSellerView)
            : []),
          ...(options.orderAdministration
            ? [
                ...orderAdministrationOps(options.orderAdministration, name),
                ...historicalOrderImportOps(options.orderAdministration, name),
                ...historicalPaidOrderImportOps(options.orderAdministration, name),
              ]
            : []),
          ...(options.orderRefunds
            ? [
                ...orderRefundOps(options.orderRefunds),
                ...stripeOrderRefundOps(options.orderRefunds),
              ]
            : []),
          ...(options.marketplaceSellerApplications
            ? marketplaceSellerApplicationOps(options.marketplaceSellerApplications)
            : []),
          ...(options.marketplaceOnboarding
            ? marketplaceOnboardingOps(options.marketplaceOnboarding)
            : []),
          ...(options.marketplace?.policyManagement
            ? marketplacePolicyOps(options.marketplace.policyManagement)
            : []),
          ...(options.marketplaceAudit ? marketplaceAuditOps(options.marketplaceAudit) : []),
          ...(options.marketplacePrivateNotes
            ? marketplacePrivateNoteOps(options.marketplacePrivateNotes)
            : []),
          ...(options.providerCheckout || stripeCheckout
            ? providerCheckoutOps(
                name,
                resolveOwner,
                options.providerCheckout,
                options.resolveShopperKind,
                stripeCheckout,
              )
            : []),
          ...(options.providerConnectionChecks
            ? providerConnectionOps(options.providerConnectionChecks)
            : []),
          ...(options.offlinePayments
            ? offlinePaymentOps(
                name,
                resolveOwner,
                options.offlinePayments,
                options.resolveShopperKind,
              )
            : []),
          ...(options.reviewRequests ? productReviewRequestOps(name) : []),
          ...(options.stockNotifications
            ? productStockNotificationOps(name, options.stockNotifications)
            : []),
        ]
      : []),
  ];
}

/** Operation types for a host's CMS client registration. */
export type CheckoutOps = ReadonlyArray<
  | ReturnType<typeof createCartOps>[number]
  | ReturnType<typeof marketplaceSellerPayoutOps>[number]
  | ReturnType<typeof storeVisibilityOps>[number]
>;

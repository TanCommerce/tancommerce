/** Shared commerce entity types (scaffold surface; expand per phase). */

export type ProductType = "simple" | "variable" | "subscription" | "digital" | "bundle";

export type OrderStatus =
  | "pending"
  | "paid"
  | "fulfilled"
  | "cancelled"
  | "refunded"
  | "partially_refunded";

export type PaymentStatus =
  | "unpaid"
  | "authorized"
  | "paid"
  | "failed"
  | "refunded"
  | "partially_refunded";

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "paused"
  | "cancelled"
  | "expired";

export type CartItem = {
  variantId: string;
  productId: string;
  quantity: number;
  /** Snapshot unit price in minor units at add-to-cart; re-priced at checkout. */
  unitAmount: number;
  currency: string;
};

import type { createTancommerceDefinition } from "./plugin/definition.ts";
import type { CmsSession } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";

/** Resolve a stable, namespaced shopper or guest identity from host-verified credentials. */
export type ResolveCartOwner = (request: Request) => string | null | Promise<string | null>;

export type Cart = { items: Array<CartItem>; currency: string | null };

/** Extensions must return only shopper-safe issue details and a stable rule version. */
export type CommerceValidationExtension = {
  id: string;
  /** Acquire locks held until checkout confirmation commits. */
  lockForCheckout?: (transaction: StorageOps) => Promise<void>;
  validate(input: {
    stage: "cart" | "checkout";
    items: ReadonlyArray<Readonly<CartItem>>;
    request: Request;
  }): Promise<{
    version: string;
    issues: Array<{
      code: string;
      message: string;
      productId?: string;
      variantId?: string;
      limit?: number;
    }>;
  }>;
};

export type CheckoutAdjustments = {
  shipping: number;
  discount: number;
  tax: number;
  shippingMethodId?: string;
};

export type StripeCheckoutOptions = {
  successUrl: string;
  cancelUrl: string;
  /** Return null when a configured adjustment or selected shipping method is unavailable. */
  resolveAdjustments?: (input: {
    request: Request;
    items: ReadonlyArray<Readonly<CartItem>>;
    currency: string;
    subtotal: number;
  }) => CheckoutAdjustments | null | Promise<CheckoutAdjustments | null>;
};

export type GuestOrderRecoveryOptions = { origin: string; lookupKey: string };

export type CheckoutQuote = {
  /** Identifies the cart revision and catalog prices the shopper saw. */
  version: string;
  currency: string;
  items: Array<CartItem & { lineSubtotal: number }>;
  /** Merchandise subtotal in minor units, before tax, shipping, and discounts. */
  subtotal: number;
  adjustments: CheckoutAdjustments;
  payableAmount: number;
  priceChanges: Array<{
    variantId: string;
    previous: { unitAmount: number; currency: string };
    current: { unitAmount: number; currency: string };
  }>;
};

export type ConfirmedCheckout = {
  id: string;
  status: "reserved";
  quoteVersion: string;
  currency: string;
  subtotal: number;
  /** ISO timestamp when the stock hold expires. */
  expiresAt: string;
} & (
  | Pick<CheckoutQuote, "adjustments" | "payableAmount">
  | { adjustments?: never; payableAmount?: never }
);

export type TanCommerceOptions = {
  validationExtensions?: Array<CommerceValidationExtension>;
  /**
   * Plugin / definition name. Default `tancommerce`.
   * Useful if a host ever mounts multiple independent stores.
   */
  id?: string;
  /** Supply the same custom definition object used by the CMS host. */
  definition?: ReturnType<typeof createTancommerceDefinition>;
  /** Required when the supplied build-time definition enables cart operations. */
  resolveCartOwner?: ResolveCartOwner;
  resolveShopperKind?: (
    request: Request,
  ) => "guest" | "account" | undefined | Promise<"guest" | "account" | undefined>;
  authorizeCheckoutRecovery?: (
    session: CmsSession,
    request?: Request,
  ) => boolean | Promise<boolean>;
  /** Server-side URLs and optional adjustments for Stripe-hosted checkout. */
  stripeCheckout?: StripeCheckoutOptions;
  guestOrderRecovery?: GuestOrderRecoveryOptions;
};

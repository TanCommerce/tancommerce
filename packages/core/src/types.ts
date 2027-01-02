import type { VendorFixedCommission } from "./marketplace-commission.ts";
import type { ManagedWebhooksOptions } from "./managed-webhooks.ts";
import type { CommerceOperatorStatusOptions } from "./commerce-operator-status.ts";
import type { OrderWebhookOptions } from "./order-webhooks.ts";
import type { CommerceWebhookOptions } from "./commerce-webhooks.ts";
import type { PickupDetails } from "./shipping-pickup.ts";
import type { OrderShippingConfig } from "./order-shipping.ts";
import type { AbandonedCartOptions } from "./abandoned-cart.ts";
/** Shared commerce entity types (scaffold surface; expand per phase). */

import type { TaxPriceBasis } from "./tax.ts";
import type { StoreDimensionUnit } from "./dimension-unit.ts";
import type { ProductDimensions } from "./shipping-dimensions.ts";
import type { StoreWeightUnit } from "./weight-unit.ts";
import type { CheckoutShippingTaxClass } from "./shipping-tax-class.ts";
import type { JsonValue } from "@tanstack/cms-core/definition";

export type CommerceItemConfiguration = Record<string, JsonValue>;

export type ProductType = "simple" | "variable" | "subscription" | "digital" | "bundle" | "grouped";

export type OrderStatus =
  | "pending"
  | "on-hold"
  | "processing"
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
  /** Published attribute term IDs selected for a wildcard variation. */
  attributeTermIds?: Array<string>;
  quantity: number;
  /** Snapshot unit price in minor units at add-to-cart; re-priced at checkout. */
  unitAmount: number;
  currency: string;
  /** Extension-owned, validated shopper selections. */
  configuration?: CommerceItemConfiguration;
  /** Server-derived adjustment to the entire line in currency minor units. */
  lineAdjustment?: number;
  /** Server-derived visibility for components retained for stock and fulfillment. */
  shopperHidden?: true;
  /** Configuration revisions used to price this line. */
  pricingVersions?: Array<[string, string]>;
};

/** An opt-in bundle integration. Its pricing and validation are always installed together. */
export type CommerceCartBundleExtension = {
  id: string;
  pricing: CommerceItemPricingExtension;
  validation: CommerceValidationExtension;
  resolve(input: { productId: string; quantity: number; selection: JsonValue }): Promise<
    Array<{
      variantId: string;
      quantity: number;
      attributeTermIds?: Array<string>;
      configuration: CommerceItemConfiguration;
    }>
  >;
  groupKey(configuration: JsonValue): string;
  /** Authorize changes to an existing bundle using current merchant settings. */
  canEdit?(configuration: JsonValue): Promise<boolean>;
  /** Reconstruct a validated bundle request from a server-owned cart line. */
  resize(
    configuration: JsonValue,
    quantity: number,
  ): {
    productId: string;
    quantity: number;
    selection: JsonValue;
  };
};

export type CommerceItemPricingExtension = {
  id: string;
  /** Permit bundle parents only when this extension owns their configuration. */
  allowBundleParent?: boolean;
  lockForCheckout?: (transaction: StorageOps) => Promise<void>;
  /** Project a validated configured line into its physical shipping representation. */
  projectShipping?: (input: {
    item: Readonly<CheckoutAdjustmentItem>;
    configuration: unknown;
    transaction?: StorageOps;
    bundleContainer?: {
      requiresShipping: boolean;
      weight: number;
      shippingClassId?: string;
      dimensions?: ProductDimensions;
    };
  }) => Promise<
    | {
        requiresShipping: boolean;
        weight?: number;
        shippingClassId?: string;
        dimensions?: ProductDimensions;
        valueVariantIds?: Array<string>;
      }
    | undefined
  >;
  resolve(input: {
    item: Readonly<CartItem>;
    configuration: unknown;
    transaction?: StorageOps;
    /** Server-resolved cart owner. Never supplied by the shopper. */
    cartOwner?: string;
  }): Promise<{
    adjustment: number;
    configuration?: JsonValue;
    version: string;
    shopperHidden?: true;
  }>;
};

/** Shopper-supplied location for host-owned checkout destination and tax policy. */
export type CheckoutDestination = {
  country: string;
  region?: string;
  postcode?: string;
  city?: string;
};

export type ProductTaxStatus = "taxable" | "shipping" | "none";

export type CheckoutTaxBreakdown = {
  /** Whether catalog line amounts already include product tax. Omitted legacy values mean exclusive. */
  priceBasis?: TaxPriceBasis;
  lines: Array<{
    variantId: string;
    taxClass: string;
    /** Tax removed from the entered amount at the shop base location. */
    baseTaxAmount?: number;
    amount: number;
    netAmount: number;
    taxes: Array<{ rateId: number | string; amount: number }>;
    taxAmount: number;
    grossAmount: number;
  }>;
  shipping: {
    taxClass: string | null;
    amount: number;
    netAmount: number;
    taxes: Array<{ rateId: number | string; amount: number }>;
    taxAmount: number;
    grossAmount: number;
  };
  taxAmount: number;
};

/** Server-resolved fee line retained with the checkout and resulting order price. */
export type CheckoutFee = {
  id: string;
  name: string;
  /** Fee amount before tax, in the checkout currency's minor units. */
  amount: number;
  taxable: boolean;
  /** Canonical tax class for taxable fees, or null for a non-taxable fee. */
  taxClass: string | null;
  taxes: Array<{ rateId: number | string; amount: number }>;
  taxAmount: number;
  grossAmount: number;
};

/** Server-derived current catalog data passed to the trusted checkout adjustment callback. */
export type CheckoutAdjustmentItem = CartItem & {
  lineSubtotal: number;
  /** Server-derived shipping eligibility. Core always supplies this value. */
  requiresShipping?: boolean;
  /** Physical shipping value before coupon discounts for an assembled bundle. */
  shippingValue?: number;
  /** WooCommerce-compatible status inherited from the product for all of its variants. */
  taxStatus: ProductTaxStatus;
  /** Canonical class slug, with an empty string representing the standard class. */
  taxClass: string;
  /** Server-resolved catalog class for host shipping and tax policy. */
  shippingClassId?: string;
  /** Per-item weight from the server-resolved catalog, present only for shipped products. */
  weight?: number;
  /** Store measurement unit used by the product's weight field. */
  weightUnit?: StoreWeightUnit;
  /** Server-resolved physical measurements for host shipping rules. */
  dimensions?: ProductDimensions;
  dimensionUnit?: StoreDimensionUnit;
};

/** Trusted per-line prices used only as the basis for validating checkout coupons. */
export type CheckoutCouponPricingResolution = {
  lineSubtotals: ReadonlyArray<{ variantId: string; lineSubtotal: number }>;
  /** Binds coupon pricing to the host policy used to derive these amounts. */
  version: string;
};

export type CheckoutCouponPricingInput = {
  request: Request;
  items: ReadonlyArray<Readonly<CheckoutAdjustmentItem>>;
  currency: string;
  subtotal: number;
  shippingTaxClass: CheckoutShippingTaxClass;
  shippingMethodId?: string;
  checkoutDestination?: Readonly<CheckoutDestination>;
  billingDestination?: Readonly<CheckoutDestination>;
};

export type CheckoutCouponPricingResolver = (
  input: CheckoutCouponPricingInput,
) => CheckoutCouponPricingResolution | null | Promise<CheckoutCouponPricingResolution | null>;

import type { createTancommerceDefinition } from "./plugin/definition.ts";
import type { CmsOpContext, CmsSession } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import type { startProviderCheckout } from "./provider-checkout-start.ts";
import type { reconcileProviderCheckout } from "./provider-checkout-settlement.ts";
import type { bindStripeMarketplaceDestinations } from "./marketplace-onboarding.ts";

/** Resolve a stable, namespaced shopper or guest identity from host-verified credentials. */
export type ResolveCartOwner = (request: Request) => string | null | Promise<string | null>;

export type ShopperAddress = {
  firstName: string;
  lastName: string;
  company?: string;
  address1: string;
  address2?: string;
  city: string;
  region?: string;
  postcode?: string;
  country: string;
  phone?: string;
};

export type ShopperAddressKind = "billing" | "shipping";

/** Host-owned persistence for account addresses; `owner` comes from ResolveCartOwner. */
export type ShopperAddressBook = {
  read: (input: {
    request: Request;
    owner: string;
  }) =>
    | { billing: ShopperAddress | null; shipping: ShopperAddress | null }
    | Promise<{ billing: ShopperAddress | null; shipping: ShopperAddress | null }>;
  save: (input: {
    request: Request;
    owner: string;
    kind: ShopperAddressKind;
    address: ShopperAddress | null;
  }) => void | Promise<void>;
};

export type OfflinePaymentMethod = "bank_transfer" | "cheque" | "cod";

export type OfflinePaymentStaffAction =
  | "read_settings"
  | "write_settings"
  | "read_order"
  | "record_receipt"
  | "record_collection"
  | "request_refund"
  | "cancel_order";

export type OfflinePaymentStaffAuthorizationInput = {
  action: OfflinePaymentStaffAction;
  session: CmsSession;
  request: Request;
  storeKey: string;
  orderId?: string;
};

/** Host-owned authorization for private offline settings and money-state actions. */
export type OfflinePaymentsConfig = {
  authorize: (input: OfflinePaymentStaffAuthorizationInput) => boolean | Promise<boolean>;
};

export type Cart = {
  /** Current shopper-safe cart view. Backorder notices are derived from server inventory. */
  items: Array<CartItem & { backorderNotice?: true }>;
  currency: string | null;
  /** Applied shopper coupons in the order the shopper added them. */
  couponCodes?: Array<string>;
  /** The first applied coupon, retained for callers written for the single-coupon API. */
  couponCode?: string;
  /** Shopper-supplied checkout location used only when the store selects billing tax basis. */
  billingDestination?: CheckoutDestination;
  checkoutDestination?: CheckoutDestination;
  shippingMethodId?: string;
};

export type CheckoutCoupon = {
  /** Stable coupon document identity for historical reporting. */
  couponId?: string;
  code: string;
  discountType: "percent" | "fixed_product" | "fixed_cart";
  discount: number;
  lineDiscounts: Array<{ variantId: string; amount: number }>;
  ruleRevision: number;
  freeShipping: boolean;
  /** Optional for checkout snapshots created before calculation policy metadata existed. */
  calculationMode?: "independent" | "sequential";
  calculationPolicyRevision?: number;
  calculationOrder?: number;
  /** Optional for checkout snapshots created before coupon enablement was configured. */
  couponEnabledPolicyRevision?: number;
};

export type CommerceProductCsvExtension = {
  /** `Meta: <key>` columns with a 1–120 character alphanumeric, underscore, or hyphen key. */
  columns: ReadonlyArray<string>;
  authorize(input: { context: CmsOpContext; action: "export" | "import" }): void | Promise<void>;
  exportFields(input: {
    productIds: ReadonlyArray<string>;
    variantIds?: ReadonlyArray<string>;
    storage: StorageOps;
    context: CmsOpContext;
  }): Promise<{
    fieldsByProductId: Readonly<Record<string, Readonly<Record<string, string>>>>;
    fieldsByVariantId?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    omissions: ReadonlyArray<{
      productId: string;
      field: string;
      reason: string;
    }>;
  }>;
  validateImportRows(input: {
    rows: ReadonlyArray<{
      row: number;
      productId?: string;
      scope?: "product" | "variant";
      fields: Readonly<Record<string, string>>;
    }>;
    storage: StorageOps;
    context: CmsOpContext;
  }): Promise<ReadonlyArray<{ row: number; field: string; message: string }>>;
  prepareImport(input: { transaction: StorageOps; context: CmsOpContext }): Promise<void>;
  importFields(input: {
    productId: string;
    scope?: "product" | "variant";
    fields: Readonly<Record<string, string>>;
    transaction: StorageOps;
    context: CmsOpContext;
  }): Promise<void>;
};

/** Extensions must return only shopper-safe issue details and a stable rule version. */
export type CommerceValidationExtension = {
  id: string;
  /** Optional server-side product CSV mapping for this extension's product fields. */
  productCsv?: CommerceProductCsvExtension;
  /** Acquire locks held until checkout confirmation commits. */
  lockForCheckout?: (transaction: StorageOps) => Promise<void>;
  validate(input: {
    stage: "cart" | "checkout";
    items: ReadonlyArray<Readonly<CartItem>>;
    request: Request;
    /** Owner-scoped destinations from the current cart, supplied during checkout validation. */
    checkoutDestination?: Readonly<CheckoutDestination>;
    billingDestination?: Readonly<CheckoutDestination>;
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
  /** Combined item, shipping, and fee tax in minor units. */
  tax: number;
  /** Optional, server-derived line and rate allocation retained with the accepted order price. */
  taxBreakdown?: CheckoutTaxBreakdown;
  /** Trusted host-resolved fees. Client input is never used to determine these values. */
  fees?: Array<CheckoutFee>;
  shippingMethodId?: string;
  shippingPackages?: Array<{
    id: string;
    amount: number;
    carrier?: "chowdeck-relay" | "fez-delivery";
  }>;
  pickup?: PickupDetails;
};

/** Additional trusted inputs used to evaluate free-shipping thresholds. */
export type CheckoutAdjustmentResolution = CheckoutAdjustments & {
  /** Package evidence for a seller-scoped shipping waiver. Shipping and tax use the effective amounts. */
  marketplaceShippingPackages?: ReadonlyArray<{
    id: string;
    variantIds: ReadonlyArray<string>;
    undiscountedAmount: number;
    amount: number;
    taxAmount?: number;
    carrier?: "chowdeck-relay" | "fez-delivery";
  }>;
  /** Fresh server offers for configured host-resolved shipping methods. */
  shippingOffers?: ReadonlyArray<{
    methodId: string;
    amount: number;
    revision: string;
    packages?: Array<{ id: string; amount: number; carrier?: "chowdeck-relay" | "fez-delivery" }>;
  }>;
  /** Opaque server policy revision included in the quote version, never returned to shoppers. */
  adjustmentVersion?: string;
  /** Required when a selected free-shipping method has a minimum amount rule. */
  freeShippingThreshold?: {
    /** Merchandise subtotal as shown to the shopper, before coupon discounts. */
    displayedSubtotal: number;
    /** Tax portion of discounts, used only when displayedSubtotal includes tax. */
    discountTax: number;
    pricesIncludeTax: boolean;
  };
};

/** Resolve trusted server-side marketplace policy and line ownership. */
export type MarketplaceCheckoutConfig = {
  /** Lock host data read by resolve in the confirmation transaction; core locks its records too. */
  lockForCheckout: (transaction: StorageOps) => Promise<void>;
  /** Enable seller shipping waivers when the shipping resolver returns package evidence. */
  sellerFreeShipping?: true;
  /** Credit seller-owned shipping using verified package evidence from checkout. */
  allocateSellerShipping?: true;
  /** Credit verified exclusive checkout taxes to their line or package owner. */
  allocateSellerTax?: true;
  /** Enable marketplace coupons using the same trusted ownership source as resolve. */
  resolveCouponOwners?: (input: {
    request: Request;
    items: ReadonlyArray<Readonly<CartItem>>;
  }) => Promise<{
    marketplaceId: string;
    lines: Array<{ variantId: string; sellerId?: string }>;
  }>;
  /** Optional core-managed revisioned policy and seller commission overrides. */
  policyManagement?: MarketplacePolicyManagementConfig;
  resolve: (input: {
    request: Request;
    items: ReadonlyArray<Readonly<CartItem>>;
    currency: string;
    adjustments: Readonly<CheckoutAdjustments>;
  }) => Promise<{
    /** Stable server-derived tenant identity, frozen into the reviewed allocation. */
    marketplaceId: string;
    policyRevision: string;
    defaultCommissionBps: number;
    defaultVendorFixedCommission?: VendorFixedCommission;
    feeBearer: "platform" | "seller" | "customer";
    routing: "payment" | "fulfillment";
    lines: Array<{
      variantId: string;
      sellerId?: string;
      /** Legacy host-resolved per-line commission; seller policy keeps precedence over this value. */
      commissionBps?: number;
      /** Trusted product-level percentage override; takes precedence over seller and store rates. */
      productCommissionBps?: number;
      /** Trusted fixed vendor earnings per unit, mutually exclusive with productCommissionBps. */
      productVendorFixedCommission?: VendorFixedCommission;
    }>;
    discounts: Array<{ id: string; amount: number; eligibleLineIds: Array<string> }>;
  }>;
};

/** Private, revisioned marketplace policy frozen into each confirmed allocation. */
export type MarketplacePolicy = {
  marketplaceId: string;
  defaultCommissionBps: number;
  defaultVendorFixedCommission?: VendorFixedCommission;
  feeBearer: "platform" | "seller" | "customer";
  routing: "payment" | "fulfillment";
  revision: number;
  updatedAt: number;
  updatedBy: string;
};

/** Seller identity is an opaque host binding; raw identity credentials are never persisted here. */
export type MarketplaceSeller = {
  marketplaceId: string;
  sellerId: string;
  hostIdentityHash: string;
  status: "pending" | "active" | "restricted" | "disabled";
  /** `0` is an explicit override; only undefined inherits the marketplace default. */
  commissionOverrideBps?: number;
  vendorFixedCommissionOverride?: VendorFixedCommission;
  revision: number;
  updatedAt: number;
  updatedBy: string;
};

/** Provider account associations retain references and proof digests, never credentials. */
export type MarketplaceSellerProviderAccount = {
  scope: { marketplace: string; account: string; environment: "test" | "live" };
  sellerId: string;
  providerId: string;
  providerAccountRef: string;
  country: string;
  currency: string;
  eligibility: "unchecked" | "capability_active" | "restricted" | "unavailable";
  /** Digest of provider-authenticated ownership evidence; never retain the challenge secret. */
  proofHash: string;
  maskedDestination?: string;
  checkedAt: number;
};

export type MarketplacePolicyValues = Pick<
  MarketplacePolicy,
  "defaultCommissionBps" | "defaultVendorFixedCommission" | "feeBearer" | "routing"
>;

/** Least-privilege transaction view needed to verify a host seller binding. */
export type MarketplaceGovernanceTransaction = {
  lockCollection?: StorageOps["lockCollection"];
  getDocument: (
    collection: string,
    id: string,
  ) => Promise<
    (Pick<IndexedDocumentRecord, "doc"> & Partial<Pick<IndexedDocumentRecord, "deletedAt">>) | null
  >;
  getDocuments: (
    collection: string,
    ids: Array<string>,
  ) => Promise<
    Array<Pick<IndexedDocumentRecord, "doc"> & Partial<Pick<IndexedDocumentRecord, "deletedAt">>>
  >;
};

/** Enables authorized CMS policy operations and uses their records during checkout allocation. */
export type MarketplacePolicyManagementConfig = {
  /** Stable server-configured identity for this installation's single marketplace. */
  marketplaceId: string;
  /** Used until the first authorized policy update creates the persisted revision 1 record. */
  initialPolicy: MarketplacePolicyValues;
  /** Recheck the action-specific grant and lock its host record until this transaction commits. */
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    action: "read_policy" | "update_policy" | "update_seller";
    sellerId?: string;
  }) => boolean | Promise<boolean>;
  /**
   * Return a digest of the host-verified seller subject; never return a raw credential.
   * When transaction is present, lock the host seller binding until it commits.
   */
  resolveSellerIdentity: (input: {
    request: Request;
    /** Present on confirmation and staff mutation; quotes may perform a read-only resolution. */
    transaction?: MarketplaceGovernanceTransaction;
    sellerId: string;
  }) => string | null | Promise<string | null>;
};

/** Host authorization for private vendor and product notes. */
export type MarketplacePrivateNotesConfig = {
  marketplaceId: string;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    action: "read" | "create" | "edit" | "delete" | "solve" | "migrate";
    targetType: "seller" | "product";
    targetId: string;
  }) => boolean | Promise<boolean>;
  /** List the vendor's products in stable order, including unpublished products.
   * The host must enforce marketplace ownership and return the full candidate count. */
  listVendorProducts?: (input: {
    transaction: StorageOps;
    sellerId: string;
    limit: number;
    offset: number;
  }) =>
    | { productIds: Array<string>; total: number }
    | Promise<{ productIds: Array<string>; total: number }>;
  /** Read and clear the host's legacy vendor Notes field in the supplied transaction.
   * Return null when there is no legacy note. Never return a value from client input. */
  consumeLegacyVendorNote?: (input: {
    transaction: StorageOps;
    targetId: string;
  }) => string | null | Promise<string | null>;
};

/** Staff-scoped access and retention policy for the private marketplace audit ledger. */
export type MarketplaceAuditConfig = {
  marketplaceId: string;
  /** Defaults to 365 days; hosts may extend or shorten it for their obligations. */
  retentionDays?: number;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    action: "read" | "set_hold" | "release_hold" | "purge";
  }) => boolean | Promise<boolean>;
};

/** Host must lock permission and evidence data read by these callbacks until the transaction commits. */
export type MarketplaceFulfillmentConfig = {
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
    sellerId: string;
    action: "record" | "revoke";
  }) => boolean | Promise<boolean>;
  resolveEvidence: (input: {
    transaction: StorageOps;
    orderId: string;
    sellerId: string;
  }) => Promise<null | {
    evidenceRevision: string;
    units: Array<{ lineId: string; quantity: number }>;
  }>;
};

export type MarketplaceRefundSelection =
  | { kind: "full" }
  | {
      kind: "partial";
      lines: Array<{ lineId: string; quantity: number }>;
      shipping: number;
      shippingPackages?: Array<{ packageId: string; amount: number }>;
      tax: number;
      taxComponents?: Array<{ componentId: string; amount: number }>;
    };

/** Host must lock permission and seller-scope data until the transaction commits. */
export type MarketplaceRefundConfig = {
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
    action: "preview" | "reserve" | "read" | "restock" | "notify";
    selection: MarketplaceRefundSelection;
    exposureAcknowledged: boolean;
  }) => boolean | Promise<boolean>;
};

/** The host locks the staff grant and order scope until the exception read commits. */
export type PaymentExceptionConfig = {
  /** Return only orders the staff member may discover, with a scope-bound opaque cursor. */
  listAuthorizedOrders?: (input: {
    session: CmsSession;
    request: Request;
    cursor?: string;
    limit: number;
  }) => Promise<{ orderIds: Array<string>; nextCursor: string | null }>;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
    action: "read" | "list" | "acknowledge";
  }) => boolean | Promise<boolean>;
};

/** Host-authorized read-only checks for configured server-side provider credentials. */
export type ProviderConnectionChecksConfig = {
  checks: ReadonlyArray<{
    providerId: string;
    label: string;
    checkConnection: () => Promise<{ status: "authenticated" }>;
  }>;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    providerId: string;
  }) => boolean | Promise<boolean>;
};

/** Host locks the staff grant and marketplace mapping until recovery commits. Recovery affects the entire order, so a seller-only grant is insufficient. */
export type MarketplaceRecoveryConfig = {
  listAuthorizedTargets: (input: {
    session: CmsSession;
    request: Request;
    kind: "payment" | "fulfillment";
    cursor?: string;
    limit: number;
  }) => Promise<{ targetIds: Array<string>; nextCursor: string | null }>;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    checkoutId: string;
    kind: "payment" | "fulfillment";
    action: "read" | "retry";
  }) => boolean | Promise<boolean>;
};

/** Server-owned seller identity and application review permissions. */
export type MarketplaceSellerApplicationConfig = {
  marketplaceId: string;
  origin: string;
  /** Send application receipts and decisions to the verified applicant through the host mail adapter. */
  emailNotifications?: { statusUrl?: string };
  /** Require a payout country selected from this host-managed list of two-letter country codes. */
  payoutCountries?: ReadonlyArray<string>;
  /** Read country eligibility for the active payout account. An empty list closes intake. */
  resolvePayoutCountries?: () => Promise<ReadonlyArray<string>>;
  resolveApplicant: (input: {
    request: Request;
    transaction: StorageOps;
  }) =>
    | { sellerSubject: string; verifiedEmail: string }
    | null
    | Promise<{ sellerSubject: string; verifiedEmail: string } | null>;
  authorizeStaff: (input: {
    request: Request;
    session: CmsSession;
    transaction: StorageOps;
    marketplaceId: string;
    action: "list" | "decide";
  }) => boolean | Promise<boolean>;
};

/** The host must lock the staff grant and seller identity until the transaction commits. */
export type MarketplaceOnboardingConfig = {
  /** Require staff approval for the resolved seller identity before provider onboarding. */
  requireApprovedSellerApplication?: true;
  /** Send an invitation to the authenticated seller area operated by this host. */
  invitation?: {
    sellerPortalUrl: string;
    resolveRecipient: (input: {
      session: CmsSession;
      request: Request;
      transaction: StorageOps;
      scope: { marketplace: string; account: string; environment: "test" | "live" };
      sellerId: string;
      sellerSubject: string;
    }) => Promise<{ sellerSubject: string; email: string } | null>;
  };
  activationEmail?: {
    marketplaceId: string;
    /** Read the seller's current host identity and verified email in the supplied transaction. */
    resolveRecipient(input: {
      transaction: StorageOps;
      sellerId: string;
      scope: { marketplace: string; account: string; environment: "test" | "live" };
    }): Promise<{ sellerSubject: string; email: string } | null>;
  };
  authorizeAndResolve: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    action: "begin" | "complete";
    sellerId: string;
    providerId: string;
    currency: string;
  }) => Promise<null | {
    scope: { marketplace: string; account: string; environment: "test" | "live" };
    sellerSubject: string;
  }>;
  /** Authenticate provider evidence bound to the challenge and host seller; a claimed ID is insufficient. */
  verify: (input: {
    scope: { marketplace: string; account: string; environment: "test" | "live" };
    sellerId: string;
    sellerSubject: string;
    providerId: string;
    currency: string;
    /** Country recorded on the approved application, when the approval gate is enabled. */
    payoutCountry?: string;
    token: string;
  }) => Promise<null | {
    providerAccountRef: string;
    country: string;
    currency: string;
    proofId: string;
  }>;
};

/** Tax allocations for POS charges and, when needed, existing host fee lines. */
export type PosCustomAmountResolution = {
  charges: Array<{
    taxClass: string | null;
    taxes: Array<{ rateId: number | string; amount: number }>;
  }>;
  hostFeeTaxes?: Array<{ id: string; taxes: Array<{ rateId: number | string; amount: number }> }>;
  version: string;
};

export type PosStaffAction =
  | "catalog"
  | "catalog_feed"
  | "capabilities"
  | "quote"
  | "cash_sale"
  | "custom_amount"
  | "coupon_shopper"
  | "order_history"
  | "receipt_print"
  | "receipt_email";

/** Server-owned POS location and tax policy. The resolver must authorize the staff member for the location. */
export type PointOfSaleOptions = {
  /** Optional host grant for POS-only staff. A missing grant denies the action. */
  authorizeStaff?: (input: {
    request: Request;
    session: CmsSession;
    action: PosStaffAction;
    locationId?: string;
  }) => boolean | Promise<boolean>;
  resolveLocation: (input: {
    request: Request;
    session: CmsSession;
    locationId: string;
  }) => CheckoutDestination | null | Promise<CheckoutDestination | null>;
  /** Return the location's supported cash currency, or null when cash is unavailable. */
  resolveCashCurrency: (input: {
    request: Request;
    session: CmsSession;
    locationId: string;
    country: string;
  }) => string | null | Promise<string | null>;
  /**
   * Verify an opaque shopper reference for this staff member and location.
   * Return the same stable owner used by online cart ownership, and a verified
   * billing email when available. Never derive either from untrusted POS input.
   */
  resolveCouponShopper?: (input: {
    request: Request;
    session: CmsSession;
    locationId: string;
    reference: string;
    transaction?: StorageOps;
  }) =>
    | { owner: string; billingEmail?: string }
    | null
    | Promise<{ owner: string; billingEmail?: string } | null>;
  /** Resolve one-off charges and any taxable host fees with a shared rounding policy. */
  resolveCustomAmounts?: (input: {
    request: Request;
    session: CmsSession;
    locationId: string;
    destination: Readonly<CheckoutDestination>;
    currency: string;
    charges: ReadonlyArray<Readonly<{ amount: number; taxable: boolean }>>;
    hostFees?: ReadonlyArray<Readonly<CheckoutFee>>;
  }) => PosCustomAmountResolution | null | Promise<PosCustomAmountResolution | null>;
  resolveAdjustments: NonNullable<StripeCheckoutOptions["resolveAdjustments"]>;
  resolveCouponPricing?: CheckoutCouponPricingResolver;
};

export type StripeCheckoutTaxOptions = {
  account: string;
  /** Sandbox-only checkout integration until tax refunds are wired. */
  environment: "test";
  addressSource: "shipping" | "billing";
  taxCodeForItem?: (item: Readonly<CheckoutAdjustmentItem>) => string | undefined;
  shippingTaxCode?: string;
};

export type StripePayoutEmailOptions = {
  marketplaceId: string;
  /** Resolve an opted-in or transactional recipient from the host's current seller identity. */
  resolveRecipient: (input: {
    transaction: StorageOps;
    sellerId: string;
    scope: { marketplace: string; account: string; environment: "test" | "live" };
  }) => Promise<{ email: string; sellerSubject: string } | null>;
};

export type StripeCheckoutOptions = {
  stripeTax?: StripeCheckoutTaxOptions;
  /** Opt into the Stripe Payment Element and provide its public key for this account and mode. */
  paymentElement?: { publishableKey: string };
  successUrl: string;
  cancelUrl: string;
  /**
   * Map the authenticated host shopper to a Stripe Customer in the configured account.
   * Return null for guests or shoppers without a Stripe Customer. This callback is server-only;
   * never accept the customer ID from checkout input.
   */
  resolveStripeCustomerId?: (input: {
    request: Request;
    owner: string;
  }) => string | null | Promise<string | null>;
  /** Resolve trusted line amounts before the core validates coupon eligibility and allocation. */
  resolveCouponPricing?: CheckoutCouponPricingResolver;
  /** Return null when a configured adjustment or selected shipping method is unavailable. */
  resolveAdjustments?: (input: {
    request: Request;
    items: ReadonlyArray<Readonly<CheckoutAdjustmentItem>>;
    currency: string;
    subtotal: number;
    /** Optional owner-scoped shopper location. The host still selects its configured address basis. */
    checkoutDestination?: Readonly<CheckoutDestination>;
    /** Optional owner-scoped billing location for stores configured to tax by billing address. */
    billingDestination?: Readonly<CheckoutDestination>;
    /** Owner-scoped selected method. The host derives the shipping amount from server configuration. */
    shippingMethodId?: string;
    /** Tax status from the private selected method record. Older methods default to taxable. */
    shippingMethodTaxStatus?: "taxable" | "none";
    /** Enabled host-resolved methods in the shopper destination zone. */
    availableHostShippingMethodIds?: ReadonlyArray<string>;
    /** Core-computed amount for a selected built-in weight or pickup method. */
    configuredShippingAmount?: number;
    /** Server-loaded store policy for shipping tax. Method-level `none` still takes precedence. */
    shippingTaxClass: CheckoutShippingTaxClass;
    /** Present only after core has validated the coupon against current server rules. */
    coupon?: Readonly<CheckoutCoupon>;
    /** All validated coupons in their cart application order. */
    coupons?: ReadonlyArray<Readonly<CheckoutCoupon>>;
    /** Verified seller scopes with a shipping waiver. Apply only to those sellers' packages. */
    marketplaceFreeShippingSellerIds?: ReadonlyArray<string>;
    /** Trusted pricing basis returned by `resolveCouponPricing`. */
    couponPricing?: Readonly<CheckoutCouponPricingResolution>;
  }) => CheckoutAdjustmentResolution | null | Promise<CheckoutAdjustmentResolution | null>;
};

/** Server-only configuration; the host must run the marketplace recovery scheduler. */
export type StripeMarketplaceOptions = Omit<
  Parameters<typeof bindStripeMarketplaceDestinations>[0],
  "checkoutId"
> & { recoveryScheduled: true };

/** One server-configured provider/account route and independently authenticated verifier. */
export type ProviderCheckoutRouteOptions = Parameters<typeof startProviderCheckout>[3] & {
  verify: Parameters<typeof reconcileProviderCheckout>[0]["verify"];
};

/** Trusted provider allowlist. The client may select only an ID from this configured set. */
export type ProviderCheckoutOptions = ProviderCheckoutRouteOptions & {
  alternatives?: ReadonlyArray<ProviderCheckoutRouteOptions>;
};

/** Opt-in, single-store withdrawal intake. The host owns abuse controls and staff grants. */
export type OrderWithdrawalConfig = {
  origin: string;
  merchantEmails: ReadonlyArray<string>;
  notifyCustomer?: boolean;
  notifyMerchant?: boolean;
  /** Enforce both per-client and per-email limits using trusted host request metadata. */
  admit: (input: { request: Request; email: string }) => boolean | Promise<boolean>;
  /** Grant access to the entire single-store withdrawal queue. Recheck within the transaction. */
  authorizeReview: (input: {
    request: Request;
    session: CmsSession;
    transaction: StorageOps;
    action: "read" | "review";
  }) => boolean | Promise<boolean>;
};

export type GuestOrderRecoveryOptions = { origin: string; lookupKey: string };

/** Server-only host URL resolver for customer review request links. */
export type ProductReviewRequestOptions = {
  urlForToken: (token: string, storeId: string) => string;
};

/** Host-owned URLs and admission control for public shopper stock-notification requests. */
export type ProductStockNotificationOptions = {
  urlForToken: (token: string, storeId: string, action: "confirm" | "unsubscribe") => string;
  /** Apply host-specific abuse and rate limits without receiving the raw email address. */
  admit: (input: {
    request: Request;
    storeId: string;
    variantId: string;
    emailDigest: string;
  }) => boolean | Promise<boolean>;
};

export type CheckoutQuote = {
  /** Identifies the cart revision and catalog prices the shopper saw. */
  version: string;
  currency: string;
  items: Array<CartItem & { lineSubtotal: number; backorderNotice?: true }>;
  /** Merchandise subtotal in minor units, before tax, shipping, and discounts. */
  subtotal: number;
  adjustments: CheckoutAdjustments;
  payableAmount: number;
  /** False when every product in the cart is virtual. */
  shippingRequired: boolean;
  acceptsShippingStreet?: true;
  /** True until the shopper chooses an enabled method in the matched zone. */
  shippingMethodRequired?: boolean;
  /** Eligible flat-rate and free-shipping choices for this cart and matched destination. */
  shippingMethods?: Array<{
    id: string;
    name: string;
    amount: number;
    currency: string;
    pickup?: PickupDetails;
  }>;
  /** Enabled methods that need host-specific selection or pricing behavior. */
  unsupportedShippingMethodCount?: number;
  /** Validated coupons in cart application order. */
  coupons?: Array<CheckoutCoupon>;
  /** Present for the single-coupon compatibility shape. */
  coupon?: CheckoutCoupon;
  priceChanges: Array<{
    variantId: string;
    previous: { unitAmount: number; currency: string };
    current: { unitAmount: number; currency: string };
  }>;
};

type ConfirmedCheckoutQuote = {
  quoteVersion: string;
  currency: string;
  subtotal: number;
} & (
  | Pick<CheckoutQuote, "adjustments" | "payableAmount">
  | { adjustments?: never; payableAmount?: never }
);

export type ConfirmedCheckout =
  | ({
      id: string;
      status: "reserved";
      /** ISO timestamp when the stock hold expires. */
      expiresAt: string;
    } & ConfirmedCheckoutQuote)
  | ({
      id: string;
      status: "completed";
      orderId: string;
    } & ConfirmedCheckoutQuote);

/** The host locks its verified seller identity and grant until the order read commits. */
export type MarketplaceSellerOrderEmailOptions = {
  /** Resolve the authorized seller's current email from host-owned records. */
  resolveRecipient(input: {
    transaction: StorageOps;
    marketplaceId: string;
    sellerId: string;
    orderId: string;
  }): Promise<string | null> | string | null;
};

export type MarketplaceSellerViewConfig = {
  /** Resolve the signed-in seller from trusted session state; never from route or form input. */
  resolveSellerId?: (input: {
    session: CmsSession;
    request: Request;
  }) => string | null | Promise<string | null>;
  /** Return only orders discoverable by this verified seller, with a seller- and marketplace-bound cursor. */
  listAuthorizedOrders?: (input: {
    session: CmsSession;
    request: Request;
    sellerId: string;
    cursor?: string;
    limit: number;
  }) => Promise<{ orderIds: Array<string>; nextCursor: string | null }>;
  /** Resolve the seller and marketplace allowed to manage coupon terms under the transaction. */
  resolveCouponAccess?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    action: "list" | "save";
  }) => Promise<null | { marketplaceId: string; sellerId: string }>;
  /** Resolve a seller's Stripe payout identity from trusted host state under a transaction lock. */
  resolvePayoutAccess?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sellerId: string;
  }) => Promise<null | {
    scope: { marketplace: string; account: string; environment: "test" | "live" };
    sellerSubject: string;
    currency: string;
  }>;
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
    sellerId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
};

/** Host-scoped order administration. The host owns tenant filtering and per-order staff grants. */
export type HistoricalPaidRefund = {
  sourceRefundId: number;
  reference: string;
  evidenceRef: string;
  refundedAt: string;
  observedAt: string;
  amount: number;
  currency: string;
};

export type HistoricalPaidDiscount = {
  code: string;
  discountType: "percent" | "fixed_product" | "fixed_cart";
  ruleRevision: number;
  lineDiscounts: Array<{ variantId: string; amount: number }>;
};

type HistoricalTaxedFees = {
  fees: Array<{
    id: string;
    name: string;
    amount: number;
    taxClass: string;
    taxes: Array<{ rateId: string; amount: number }>;
  }>;
  lines: Array<{ variantId: string; taxClass: string }>;
};

type HistoricalFeeAdjustments = {
  shipping?: { methodId: string; methodTitle: string; instanceId: string; amount: number };
  discount?: HistoricalPaidDiscount;
  tax?: {
    shipping?: { taxClass: string; taxes: Array<{ rateId: string; amount: number }> };
    lines: Array<{
      variantId: string;
      taxClass: string;
      taxes: Array<{ rateId: string; amount: number }>;
    }>;
  };
};

type HistoricalFeesMigrationGrant = {
  session: CmsSession;
  request: Request;
  transaction: StorageOps;
  sourceKey: string;
  sourceOrderId: number;
  orderId: string;
  variantIds: Array<string>;
  account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
  placedAt: string;
  currency: string;
  customerEmail?: string;
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>;
  fees: Array<{ id: string; name: string; amount: number }>;
};

export type HistoricalPaidMigrationGrant = {
  session: CmsSession;
  request: Request;
  transaction: StorageOps;
  sourceKey: string;
  sourceOrderId: number;
  orderId: string;
  variantIds: Array<string>;
  placedAt: string;
  currency: string;
  customerEmail?: string;
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>;
  account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
  payment: {
    provider: string;
    reference: string;
    sourceMethod: string;
    sourceTransactionId: string;
    paidAt: string;
    observedAt: string;
    evidenceRef: string;
    capturedAmount: number;
    currency: string;
  };
};

/** Safe, plain-text descriptions explicitly selected by a commerce extension. */
export type OrderLineDescription = {
  label: string;
  value: string;
  attachment?: { extensionId: "product-add-ons"; groupId: string; fieldKey: string };
};

export type OrderAdministrationConfig = {
  /** Project stored extension configuration for authorized staff order detail views only. */
  describeOrderLine?: (configuration: unknown) => Array<OrderLineDescription>;
  /** Return only order IDs in the current staff member's authorized tenant and filter scope. */
  listAuthorizedOrders: (input: {
    session: CmsSession;
    request: Request;
    /** Analytics callers require imported-order exclusion to be applied or rejected as unknown. */
    purpose?: "analytics-report";
    cursor?: string;
    limit: number;
    status?: OrderStatus;
    paymentStatus?: PaymentStatus | "no_payment_required";
    salesChannel?: "online" | "pos";
    search?: string;
    /** Request the newest orders by placement time for a first-page preview. */
    sort?: "recent";
    currency?: string;
    /** Inclusive order-total bounds in the specified currency's minor units. */
    amountMin?: number;
    amountMax?: number;
    /** Inclusive lower bound on trusted order placement time. */
    placedAtFrom?: string;
    /** Exclusive upper bound on trusted order placement time. */
    placedAtBefore?: string;
    /** Filter paid orders by confirmation time, using placement time for legacy orders. */
    paymentWindow?: { from: string; through: string };
    /** Filter completed orders by their recorded completion time. */
    completedWindow?: { from: string; through: string };
    /** Discover orders with refund-ledger records for refund-event-date reporting. */
    refundActivity?: true;
  }) => Promise<{ orderIds: Array<string>; nextCursor: string | null }>;
  /** Recheck the selected order's host grant within its read or completion transaction. */
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
  }) => boolean | Promise<boolean>;
  /** Explicit store-scoped grant for importing unpaid historical guest orders. */
  authorizeMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
  }) => boolean | Promise<boolean>;
  /** Independently verify the source customer, target account and host shopper identity. */
  authorizeAccountMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string };
  }) => boolean | Promise<boolean>;
  /** Verify fee taxes together with every historical adjustment. */
  authorizeAdjustedTaxedFeesMigration?: (
    input: Omit<HistoricalFeesMigrationGrant, "fees"> &
      HistoricalFeeAdjustments & { taxedFees: HistoricalTaxedFees },
  ) => boolean | Promise<boolean>;
  /** Verify capture, fee taxes and every historical adjustment together. */
  authorizePaidAdjustedTaxedFeesMigration?: (
    input: HistoricalPaidMigrationGrant &
      HistoricalFeeAdjustments & { taxedFees: HistoricalTaxedFees },
  ) => boolean | Promise<boolean>;
  /** Verify exclusive fee tax allocations and product tax classes independently. */
  authorizeTaxedFeesMigration?: (
    input: Omit<HistoricalFeesMigrationGrant, "fees"> & { taxedFees: HistoricalTaxedFees },
  ) => boolean | Promise<boolean>;
  /** Verify untaxed historical fee lines and account ownership independently. */
  authorizeFeesMigration?: (input: HistoricalFeesMigrationGrant) => boolean | Promise<boolean>;
  /** Verify historical shipping and untaxed fees together. */
  authorizeShippingFeesMigration?: (
    input: HistoricalFeesMigrationGrant & {
      shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    },
  ) => boolean | Promise<boolean>;
  /** Verify historical shipping and any account binding before importing an adjusted order. */
  authorizeShippingMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
    shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
  }) => boolean | Promise<boolean>;
  /** Verify shipping and the historical coupon or exclusive tax allocations together. */
  authorizeShippingAdjustedMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
    shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    discount?: HistoricalPaidDiscount;
    tax?: {
      shipping?: { taxClass: string; taxes: Array<{ rateId: string; amount: number }> };
      lines: Array<{
        variantId: string;
        taxClass: string;
        taxes: Array<{ rateId: string; amount: number }>;
      }>;
    };
  }) => boolean | Promise<boolean>;
  /** Verify source tax allocations and target rate identities before historical import. */
  authorizeTaxMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
    tax: {
      lines: Array<{
        variantId: string;
        taxClass: string;
        taxes: Array<{ rateId: string; amount: number }>;
      }>;
    };
  }) => boolean | Promise<boolean>;
  /** Verify the historical coupon rule and its line allocations before import. */
  authorizeDiscountMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
    discount: {
      code: string;
      discountType: "percent" | "fixed_product" | "fixed_cart";
      ruleRevision: number;
      lineDiscounts: Array<{ variantId: string; amount: number }>;
    };
  }) => boolean | Promise<boolean>;
  /** Verify both the historical coupon and exclusive tax allocations together. */
  authorizeDiscountTaxMigration?: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    sourceKey: string;
    sourceOrderId: number;
    orderId: string;
    variantIds: Array<string>;
    account: { sourceCustomerId: number; targetCustomerId: string; shopperOwner: string } | null;
    discount: {
      code: string;
      discountType: "percent" | "fixed_product" | "fixed_cart";
      ruleRevision: number;
      lineDiscounts: Array<{ variantId: string; amount: number }>;
    };
    tax: {
      lines: Array<{
        variantId: string;
        taxClass: string;
        taxes: Array<{ rateId: string; amount: number }>;
      }>;
    };
  }) => boolean | Promise<boolean>;
  /** Verify the capture, amount-only refund, untaxed fees and any shipping together. */
  authorizePaidUntaxedFeeRefundMigration?: (
    input: HistoricalPaidMigrationGrant & {
      fees: Array<{ id: string; name: string; amount: number }>;
      refund: HistoricalPaidRefund;
      shipping?: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    },
  ) => boolean | Promise<boolean>;
  /** Verify the capture, amount-only refund, fee taxes and every adjustment together. */
  authorizePaidTaxedFeeRefundMigration?: (
    input: HistoricalPaidMigrationGrant &
      HistoricalFeeAdjustments & {
        taxedFees: HistoricalTaxedFees;
        refund: HistoricalPaidRefund;
      },
  ) => boolean | Promise<boolean>;
  /** Verify capture and exclusive historical fee taxes together. */
  authorizePaidTaxedFeesMigration?: (
    input: HistoricalPaidMigrationGrant & { taxedFees: HistoricalTaxedFees },
  ) => boolean | Promise<boolean>;
  /** Verify capture, shipping and untaxed fees together. */
  authorizePaidShippingFeesMigration?: (
    input: HistoricalPaidMigrationGrant & {
      fees: Array<{ id: string; name: string; amount: number }>;
      shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    },
  ) => boolean | Promise<boolean>;
  /** Verify a capture and the source's untaxed fee lines together. */
  authorizePaidFeesMigration?: (
    input: HistoricalPaidMigrationGrant & {
      fees: Array<{ id: string; name: string; amount: number }>;
    },
  ) => boolean | Promise<boolean>;
  /** Verify source, catalog, account and independent captured-payment evidence in the transaction. */
  authorizePaidMigration?: (input: HistoricalPaidMigrationGrant) => boolean | Promise<boolean>;
  /** Verify the historical coupon rule and allocations on captured orders. */
  authorizePaidDiscountMigration?: (
    input: HistoricalPaidMigrationGrant & {
      discount: HistoricalPaidDiscount;
    },
  ) => boolean | Promise<boolean>;
  /** Verify both historical coupon and exclusive tax allocations on captured orders. */
  authorizePaidDiscountTaxMigration?: (
    input: HistoricalPaidMigrationGrant & {
      discount: HistoricalPaidDiscount;
      tax: {
        lines: Array<{
          variantId: string;
          taxClass: string;
          taxes: Array<{ rateId: string; amount: number }>;
        }>;
      };
    },
  ) => boolean | Promise<boolean>;
  /** Verify the original capture and independently confirmed amount-only refund. */
  authorizePaidRefundMigration?: (
    input: HistoricalPaidMigrationGrant & {
      refund: HistoricalPaidRefund;
    },
  ) => boolean | Promise<boolean>;
  /** Verify the capture, untaxed shipping charge and amount-only refund together. */
  authorizePaidShippingRefundMigration?: (
    input: HistoricalPaidMigrationGrant & {
      refund: HistoricalPaidRefund;
      shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    },
  ) => boolean | Promise<boolean>;
  /** Verify a capture with shipping and coupon or exclusive tax, including any refund. */
  authorizePaidShippingAdjustedMigration?: (
    input: HistoricalPaidMigrationGrant & {
      shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
      discount?: HistoricalPaidDiscount;
      tax?: {
        shipping?: { taxClass: string; taxes: Array<{ rateId: string; amount: number }> };
        lines: Array<{
          variantId: string;
          taxClass: string;
          taxes: Array<{ rateId: string; amount: number }>;
        }>;
      };
      refund?: HistoricalPaidRefund;
    },
  ) => boolean | Promise<boolean>;
  /** Verify the capture, refund and historical coupon or exclusive tax allocations together. */
  authorizePaidAdjustedRefundMigration?: (
    input: HistoricalPaidMigrationGrant & {
      refund: HistoricalPaidRefund;
      discount?: HistoricalPaidDiscount;
      tax?: {
        lines: Array<{
          variantId: string;
          taxClass: string;
          taxes: Array<{ rateId: string; amount: number }>;
        }>;
      };
    },
  ) => boolean | Promise<boolean>;
  /** Verify historical exclusive line-tax allocations on captured orders. */
  authorizePaidTaxMigration?: (
    input: HistoricalPaidMigrationGrant & {
      tax: {
        lines: Array<{
          variantId: string;
          taxClass: string;
          taxes: Array<{ rateId: string; amount: number }>;
        }>;
      };
    },
  ) => boolean | Promise<boolean>;
  /** Verify captured orders with a single historical untaxed shipping charge. */
  authorizePaidShippingMigration?: (
    input: HistoricalPaidMigrationGrant & {
      shipping: { methodId: string; methodTitle: string; instanceId: string; amount: number };
    },
  ) => boolean | Promise<boolean>;
  /**
   * Optional scheduler-safe sales-report export boundary. Hosts re-resolve
   * the requester's current staff session by stable user ID and repeat tenant
   * filtering and per-order authorization without relying on an HTTP request.
   */
  backgroundExport?: {
    resolveStaffSession: (userId: string) => Promise<CmsSession | null>;
    listAuthorizedOrders: (input: {
      session: CmsSession;
      /** Present for product/category analytics exports; omit for ordinary order exports. */
      purpose?: "analytics-report";
      cursor?: string;
      limit: number;
      placedAtFrom: string;
      placedAtBefore: string;
    }) => Promise<{ orderIds: Array<string>; nextCursor: string | null }>;
    authorize: (input: {
      session: CmsSession;
      transaction: StorageOps;
      orderId: string;
    }) => boolean | Promise<boolean>;
    /** Optional tenant-scoped discovery for background order exports. */
    listFilteredOrders?: (
      input: Omit<Parameters<OrderAdministrationConfig["listAuthorizedOrders"]>[0], "request">,
    ) => Promise<{ orderIds: Array<string>; nextCursor: string | null }>;
    /** Absolute HTTPS URL to the authenticated order export screen. */
    urlForOrderJob?: (jobId: string) => string;
    /** Absolute HTTPS URL to the host's CMS-authenticated product report screen. */
    urlForJob: (jobId: string) => string;
    /** Absolute HTTPS category report URL; category queueing fails closed when omitted. */
    urlForCategoryJob?: (jobId: string) => string;
    /** Absolute HTTPS downloads report URL; downloads queueing fails closed when omitted. */
    urlForDownloadJob?: (jobId: string) => string;
  };
};

/** Host grants store-scoped permission to record a refund already completed externally. */
export type OrderRefundConfig = {
  authorize: (input: {
    session: CmsSession;
    request: Request;
    transaction: StorageOps;
    orderId: string;
    action: "record_manual" | "record_pos_cash" | "request_stripe";
  }) => boolean | Promise<boolean>;
};

export type TanCommerceOptions = {
  orderWebhooks?: OrderWebhookOptions;
  commerceWebhooks?: CommerceWebhookOptions;
  managedWebhooks?: ManagedWebhooksOptions;
  operatorStatus?: CommerceOperatorStatusOptions;
  orderShipping?: OrderShippingConfig;
  abandonedCart?: AbandonedCartOptions;
  cartBundles?: CommerceCartBundleExtension;
  validationExtensions?: Array<CommerceValidationExtension>;
  itemPricingExtensions?: Array<CommerceItemPricingExtension>;
  marketplace?: MarketplaceCheckoutConfig;
  marketplaceAudit?: MarketplaceAuditConfig;
  marketplacePrivateNotes?: MarketplacePrivateNotesConfig;
  marketplaceFulfillment?: MarketplaceFulfillmentConfig;
  marketplaceRefund?: MarketplaceRefundConfig;
  paymentException?: PaymentExceptionConfig;
  marketplaceRecovery?: MarketplaceRecoveryConfig;
  marketplaceSellerView?: MarketplaceSellerViewConfig;
  /** Resolve merchant staff recipients for a verified, single-store Stripe order dispute. */
  stripeDisputeAlert?: {
    resolveRecipients?: (input: {
      storeId: string;
      orderId: string;
    }) => Promise<ReadonlyArray<string>> | ReadonlyArray<string>;
    /** Authorize recipients for a dispute on a platform-collected Connect payment. */
    resolveMarketplaceRecipients?: (input: {
      storeId: string;
      marketplaceId: string;
      stripeAccountId: string;
      livemode: boolean;
      orderId: string;
    }) => Promise<ReadonlyArray<string>> | ReadonlyArray<string>;
    /** Authorize recipients for the initial payment in the given Stripe account and mode. */
    resolveSignupRecipients?: (input: {
      stripeAccountId: string;
      livemode: boolean;
      subscriptionId: string;
      invoiceId: string;
    }) => Promise<ReadonlyArray<string>> | ReadonlyArray<string>;
    /** Authorize recipients for a renewal in the given Stripe account and mode. */
    resolveRenewalRecipients?: (input: {
      stripeAccountId: string;
      livemode: boolean;
      subscriptionId: string;
      invoiceId: string;
    }) => Promise<ReadonlyArray<string>> | ReadonlyArray<string>;
  };
  marketplaceSellerOrderEmail?: MarketplaceSellerOrderEmailOptions;
  orderAdministration?: OrderAdministrationConfig;
  orderRefunds?: OrderRefundConfig;
  marketplaceOnboarding?: MarketplaceOnboardingConfig;
  marketplaceSellerApplications?: MarketplaceSellerApplicationConfig;
  stripePayoutEmail?: StripePayoutEmailOptions;
  stripeMarketplace?: StripeMarketplaceOptions;
  providerCheckout?: ProviderCheckoutOptions;
  providerConnectionChecks?: ProviderConnectionChecksConfig;
  offlinePayments?: OfflinePaymentsConfig;
  pointOfSale?: PointOfSaleOptions;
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
  /** Opt in to account-scoped Save for Later cart operations. */
  saveForLater?: boolean;
  /** Opt in to account-scoped shopper product lists. Independent of Save for Later. */
  shopperLists?: boolean;
  /** Optional host-owned billing and shipping address persistence for signed-in shoppers. */
  shopperAddresses?: ShopperAddressBook;
  /** Enable a private CMS-backed shipping address book for signed-in shoppers. */
  nativeShippingAddressBook?: boolean;
  authorizeCheckoutRecovery?: (
    session: CmsSession,
    request?: Request,
  ) => boolean | Promise<boolean>;
  /** Grants access to the entire store-wide recovery queue, across every marketplace and seller. */
  authorizeGlobalMarketplaceRecovery?: (
    session: CmsSession,
    request: Request,
  ) => boolean | Promise<boolean>;
  /** Server-side URLs and optional adjustments for Stripe-hosted checkout. */
  stripeCheckout?: StripeCheckoutOptions;
  guestOrderRecovery?: GuestOrderRecoveryOptions;
  orderWithdrawal?: OrderWithdrawalConfig;
  reviewRequests?: ProductReviewRequestOptions;
  stockNotifications?: ProductStockNotificationOptions;
};

import type { Money } from "../money.ts";

export type PaymentProviderId = string;

/** Selected from trusted host configuration, never from shopper-controlled input. */
export type PaymentProviderScope = {
  marketplace: string;
  account: string;
  environment: "test" | "live";
};

export type HostedCheckoutInput = {
  orderDraftId: string;
  customerEmail: string;
  /** Provider customer reference resolved by the host from its verified shopper identity. */
  customerId?: string;
  amount: Money;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey?: string;
  /** Provider session expiry as epoch seconds. */
  expiresAt?: number;
  lineItems?: Array<{
    name: string;
    quantity: number;
    unitAmount: number;
    currency: string;
  }>;
  metadata?: Record<string, string>;
  /** Validated server-derived requirements; populated by the initiation boundary. */
  requirements?: CheckoutRequirements;
};

export type HostedCheckoutResult = {
  provider: PaymentProviderId;
  /** Redirect URL or client secret, depending on checkout style. */
  url?: string;
  clientSecret?: string;
  sessionId?: string;
};

/** Server-derived routing from the frozen checkout and authenticated seller associations. */
export type HostedMarketplacePlan = {
  allocation: {
    currency: string;
    payableAmount: number;
    platformAmount: number;
    routing: "payment";
    feeBearer: "platform";
    sellers: ReadonlyArray<{ sellerId: string; amount: number }>;
  };
  destinations: ReadonlyArray<{ sellerId: string; subaccount: string }>;
};

/** An unknown outcome must be reconciled using the original reference before any retry. */
export type HostedCheckoutAttemptOutcome =
  | { state: "created"; reference: string; checkout: HostedCheckoutResult }
  | { state: "unknown"; reference: string }
  | { state: "not_started"; reason: "missing_reference" | "invalid_amount" | "unsupported" };

export type ChargeInput = {
  customerEmail: string;
  amount: Money;
  paymentToken: string;
  metadata?: Record<string, string>;
};

export type ChargeResult = {
  transactionId: string;
  status: "succeeded" | "declined";
};

export type RefundInput = {
  transactionId: string;
  amount?: Money;
  reason?: string;
  idempotencyKey: string;
};

export type RefundResult = {
  refundId: string;
  status: "succeeded" | "pending" | "failed";
};

export type WebhookVerifyInput = {
  /** Raw request body bytes/string — must not be re-serialized before verify. */
  rawBody: string | ArrayBuffer | Uint8Array;
  signatureHeader: string | null;
  secret: string;
  /** Original request headers where a provider needs downgrade protection. */
  headers?: Headers;
};

export type WebhookEvent = {
  id: string;
  type: string;
  data: unknown;
  /** Provider-authenticated payment reference, when available. */
  reference?: string;
  /** Authenticated correlation only; provider readback is still required. */
  paystackDisputeEvidence?: { disputeId: string; transactionId: string; reference: string };
  /** Minimal authenticated evidence for a Paystack flat, platform-fee split. */
  paystackSplitEvidence?: {
    reference: string;
    paymentId: string;
    amount: number;
    currency: string;
    integration: string;
    fee: number;
    platformNet: number;
    sellers: Array<{ subaccount: string; amount: number }>;
    environment?: "test" | "live";
  };
};

export type PaymentProviderCapabilities = {
  hostedCheckout?: boolean;
  onPageCheckout?: boolean;
  refunds?: boolean;
  subscriptions?: boolean;
  connect?: boolean;
  splits?: boolean;
  /** Separately funded, fulfillment-time seller transfers; not an atomic checkout split. */
  sellerTransfers?: boolean;
};

export type CheckoutFeature =
  | "customer_details"
  | "billing_address"
  | "shipping_address"
  | "promotions"
  | "shipping"
  | "inclusive_tax"
  | "exclusive_tax"
  | "recurring"
  | "trial";

export type MarketplaceRoutingRequirement = {
  timing: "payment" | "fulfillment";
  feeBearer: "platform" | "seller" | "customer";
};

/** Requirements must be derived from the accepted server-side checkout. */
export type CheckoutRequirements = {
  style: "hosted" | "on_page";
  currency: string;
  paymentMethods: ReadonlyArray<string>;
  features: ReadonlyArray<CheckoutFeature>;
  marketplace?: MarketplaceRoutingRequirement;
};

/** Account-specific verified support; absence means the feature is unavailable. */
export type CheckoutSupport = {
  currencies: ReadonlyArray<string>;
  paymentMethods: ReadonlyArray<string>;
  features: ReadonlyArray<CheckoutFeature>;
  marketplace?: ReadonlyArray<MarketplaceRoutingRequirement>;
};

/**
 * Payment provider contract (DashCommerce-style registry).
 * Stripe ships in core; Paystack/Flutterwave register from satellite packages.
 */
export type PaymentProvider = {
  id: PaymentProviderId;
  label: string;
  /** Server configuration for a provider instance, when bound to one account. */
  scope?: Readonly<PaymentProviderScope>;
  capabilities: PaymentProviderCapabilities;
  checkoutSupport?: CheckoutSupport;
  charge?: (input: ChargeInput) => Promise<ChargeResult>;
  initHostedCheckout?: (input: HostedCheckoutInput) => Promise<HostedCheckoutResult>;
  initHostedMarketplaceCheckout?: (
    input: HostedCheckoutInput,
    plan: HostedMarketplacePlan,
  ) => Promise<HostedCheckoutResult>;
  refund?: (input: RefundInput) => Promise<RefundResult>;
  verifyWebhook: (input: WebhookVerifyInput) => Promise<WebhookEvent | null>;
};

export type ScopedPaymentProvider = PaymentProvider & { scope: Readonly<PaymentProviderScope> };

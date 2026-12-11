import type { Money } from "../money.ts";

export type PaymentProviderId = string;

export type HostedCheckoutInput = {
  orderDraftId: string;
  customerEmail: string;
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
};

export type HostedCheckoutResult = {
  provider: PaymentProviderId;
  /** Redirect URL or client secret, depending on checkout style. */
  url?: string;
  clientSecret?: string;
  sessionId?: string;
};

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
};

export type WebhookEvent = {
  id: string;
  type: string;
  data: unknown;
};

export type PaymentProviderCapabilities = {
  hostedCheckout?: boolean;
  onPageCheckout?: boolean;
  refunds?: boolean;
  subscriptions?: boolean;
  connect?: boolean;
  splits?: boolean;
};

/**
 * Payment provider contract (DashCommerce-style registry).
 * Stripe ships in core; Paystack/Flutterwave register from satellite packages.
 */
export type PaymentProvider = {
  id: PaymentProviderId;
  label: string;
  capabilities: PaymentProviderCapabilities;
  charge?: (input: ChargeInput) => Promise<ChargeResult>;
  initHostedCheckout?: (input: HostedCheckoutInput) => Promise<HostedCheckoutResult>;
  refund?: (input: RefundInput) => Promise<RefundResult>;
  verifyWebhook: (input: WebhookVerifyInput) => Promise<WebhookEvent | null>;
};

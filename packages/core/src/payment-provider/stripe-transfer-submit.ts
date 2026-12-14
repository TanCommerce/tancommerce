import Stripe from "stripe";
import { validatePaymentProviderScope } from "./registry.ts";
import { inspectStripeRecipient } from "./stripe-recipient.ts";
import type { PaymentProviderScope } from "./types.ts";

type Input = {
  scope: PaymentProviderScope;
  secretKey: string;
  recipientId: string;
  country: string;
  currency: string;
  sourceChargeId: string;
  paymentIntentId: string;
  paymentAmount: number;
  movementId: string;
  transferGroup: string;
  amount: number;
};

/**
 * Internal one-shot provider boundary used by the Stripe marketplace movement worker. Before
 * calling, the worker MUST persist and claim the immutable movement, authorize the seller-bound
 * destination through provider-authenticated onboarding, and ensure no prior submission is
 * unresolved. This function cannot prove those caller obligations. Never retry an unknown result.
 */
export async function submitStripeTransferOnce(
  value: Input,
): Promise<{ status: "not_started" | "unknown" } | { status: "created"; transferId: string }> {
  const input = { ...value, scope: { ...value.scope } };
  let scope: PaymentProviderScope;
  try {
    scope = validatePaymentProviderScope(input.scope);
  } catch {
    return { status: "not_started" };
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
  if (
    !mode ||
    mode !== scope.environment ||
    !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
    !/^acct_[a-zA-Z0-9]+$/.test(input.recipientId) ||
    input.recipientId === scope.account ||
    !/^[A-Z]{2}$/.test(input.country) ||
    !/^[A-Z]{3}$/.test(input.currency) ||
    !/^ch_[a-zA-Z0-9]+$/.test(input.sourceChargeId) ||
    !/^pi_[a-zA-Z0-9_]+$/.test(input.paymentIntentId) ||
    !/^movement-[a-f0-9]{64}$/.test(input.movementId) ||
    !/^order-[a-f0-9]{64}$/.test(input.transferGroup) ||
    !Number.isSafeInteger(input.paymentAmount) ||
    !Number.isSafeInteger(input.amount) ||
    input.paymentAmount <= 0 ||
    input.amount <= 0 ||
    input.amount > input.paymentAmount
  ) {
    return { status: "not_started" };
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const recipient = await inspectStripeRecipient({
      scope,
      secretKey: input.secretKey,
      recipientId: input.recipientId,
      country: input.country,
      currency: input.currency,
    });
    if (recipient.status !== "capability_active") {
      return { status: "not_started" };
    }
    const charge = await stripe.charges.retrieve(input.sourceChargeId);
    if (
      charge.object !== "charge" ||
      charge.id !== input.sourceChargeId ||
      charge.livemode !== (scope.environment === "live") ||
      charge.paid !== true ||
      charge.captured !== true ||
      charge.amount_captured !== input.paymentAmount ||
      charge.amount_refunded !== 0 ||
      charge.currency !== input.currency.toLowerCase() ||
      charge.payment_intent !== input.paymentIntentId
    ) {
      return { status: "not_started" };
    }
  } catch {
    return { status: "not_started" };
  }
  try {
    const transfer = await stripe.transfers.create(
      {
        amount: input.amount,
        currency: input.currency.toLowerCase(),
        destination: input.recipientId,
        source_transaction: input.sourceChargeId,
        transfer_group: input.transferGroup,
        metadata: { tancommerceMovementId: input.movementId },
      },
      { idempotencyKey: input.movementId },
    );
    if (
      transfer.object !== "transfer" ||
      !/^tr_[a-zA-Z0-9]+$/.test(transfer.id) ||
      transfer.livemode !== (scope.environment === "live") ||
      transfer.amount !== input.amount ||
      transfer.amount_reversed !== 0 ||
      transfer.reversed !== false ||
      transfer.currency !== input.currency.toLowerCase() ||
      transfer.destination !== input.recipientId ||
      transfer.source_transaction !== input.sourceChargeId ||
      transfer.transfer_group !== input.transferGroup ||
      transfer.metadata?.tancommerceMovementId !== input.movementId
    ) {
      return { status: "unknown" };
    }
    return { status: "created", transferId: transfer.id };
  } catch {
    return { status: "unknown" };
  }
}

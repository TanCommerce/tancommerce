import Stripe from "stripe";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

type Input = {
  scope: PaymentProviderScope;
  secretKey: string;
  chargeId: string;
  paymentIntentId: string;
  paymentAmount: number;
  amount: number;
  currency: string;
  requestKey: string;
};
type Status = "pending" | "requires_action" | "succeeded" | "failed" | "canceled";
type Observation = {
  status: "observed";
  refundId: string;
  providerStatus: Status;
  providerCreatedAt: number;
};
function status(value: string | null): value is Status {
  return (
    value === "pending" ||
    value === "requires_action" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "canceled"
  );
}
function prepare(value: Input) {
  const input = { ...value, scope: { ...value.scope } };
  try {
    input.scope = validatePaymentProviderScope(input.scope);
  } catch {
    return null;
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
  if (
    mode !== input.scope.environment ||
    !/^acct_[a-zA-Z0-9]+$/.test(input.scope.account) ||
    !/^ch_[a-zA-Z0-9]+$/.test(input.chargeId) ||
    !/^pi_[a-zA-Z0-9_]+$/.test(input.paymentIntentId) ||
    !/^refund-[a-f0-9]{64}$/.test(input.requestKey) ||
    !/^[A-Z]{3}$/.test(input.currency) ||
    !Number.isSafeInteger(input.paymentAmount) ||
    !Number.isSafeInteger(input.amount) ||
    input.amount <= 0 ||
    input.paymentAmount <= 0 ||
    input.amount > input.paymentAmount
  ) {
    return null;
  }
  return input;
}
function client(secretKey: string) {
  return new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
}
async function checkPayment(stripe: Stripe, input: Input, submitting: boolean) {
  const account = await stripe.accounts.retrieveCurrent();
  if (account.object !== "account" || account.id !== input.scope.account) {
    return false;
  }
  const charge = await stripe.charges.retrieve(input.chargeId);
  return (
    charge.object === "charge" &&
    charge.id === input.chargeId &&
    charge.livemode === (input.scope.environment === "live") &&
    charge.paid === true &&
    charge.captured === true &&
    charge.amount_captured === input.paymentAmount &&
    charge.currency === input.currency.toLowerCase() &&
    charge.payment_intent === input.paymentIntentId &&
    charge.transfer_data === null &&
    Number.isSafeInteger(charge.amount_refunded) &&
    charge.amount_refunded >= 0 &&
    charge.amount_refunded <= input.paymentAmount &&
    (!submitting || input.amount <= input.paymentAmount - charge.amount_refunded)
  );
}
function observation(refund: Stripe.Refund, input: Input): Observation | null {
  if (
    refund.object !== "refund" ||
    !/^re_[a-zA-Z0-9]+$/.test(refund.id) ||
    refund.charge !== input.chargeId ||
    refund.payment_intent !== input.paymentIntentId ||
    refund.amount !== input.amount ||
    refund.currency !== input.currency.toLowerCase() ||
    refund.metadata?.tancommerceRefundRequest !== input.requestKey ||
    !Number.isSafeInteger(refund.created) ||
    refund.created <= 0 ||
    !Number.isSafeInteger(refund.created * 1000) ||
    !status(refund.status)
  ) {
    return null;
  }
  return {
    status: "observed",
    refundId: refund.id,
    providerStatus: refund.status,
    providerCreatedAt: refund.created * 1000,
  };
}

/** Internal one-shot boundary. Caller must authorize and durably claim the exact refund and
 * bind it to the original payment before calling; unknown outcomes must be reconciled. */
export async function submitStripeRefundOnce(
  value: Input,
): Promise<Observation | { status: "not_started" | "unknown" }> {
  const input = prepare(value);
  if (!input) {
    return { status: "not_started" };
  }
  const stripe = client(input.secretKey);
  try {
    if (!(await checkPayment(stripe, input, true))) {
      return { status: "not_started" };
    }
  } catch {
    return { status: "not_started" };
  }
  try {
    const refund = await stripe.refunds.create(
      {
        charge: input.chargeId,
        amount: input.amount,
        metadata: { tancommerceRefundRequest: input.requestKey },
      },
      { idempotencyKey: input.requestKey },
    );
    return observation(refund, input) ?? { status: "unknown" };
  } catch {
    return { status: "unknown" };
  }
}

/** Inspect all bounded pages for the original request. Absence never proves no submission. */
export async function inspectStripeRefund(
  value: Input,
): Promise<Observation | { status: "unresolved" }> {
  const input = prepare(value);
  if (!input) {
    return { status: "unresolved" };
  }
  const stripe = client(input.secretKey);
  try {
    if (!(await checkPayment(stripe, input, false))) {
      return { status: "unresolved" };
    }
    let cursor: string | undefined;
    let found: Observation | null = null;
    const cursors = new Set<string>();
    for (let page = 0; page < 10; page++) {
      const params: Stripe.RefundListParams = { charge: input.chargeId, limit: 100 };
      if (cursor) {
        params.starting_after = cursor;
      }
      const result = await stripe.refunds.list(params);
      if (
        result.object !== "list" ||
        !Array.isArray(result.data) ||
        typeof result.has_more !== "boolean" ||
        result.data.length > 100
      ) {
        return { status: "unresolved" };
      }
      for (const refund of result.data) {
        if (refund.metadata?.tancommerceRefundRequest !== input.requestKey) {
          continue;
        }
        const matched = observation(refund, input);
        if (!matched || found) {
          return { status: "unresolved" };
        }
        found = matched;
      }
      if (!result.has_more) {
        return found ?? { status: "unresolved" };
      }
      const last = result.data.at(-1)?.id;
      if (!last || !/^re_[a-zA-Z0-9]+$/.test(last) || cursors.has(last)) {
        return { status: "unresolved" };
      }
      cursors.add(last);
      cursor = last;
    }
  } catch {
    return { status: "unresolved" };
  }
  return { status: "unresolved" };
}

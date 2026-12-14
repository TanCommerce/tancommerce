import { createHash } from "node:crypto";
import type { PaymentProviderScope } from "tancommerce/payment-provider";
import {
  isPaystackObject as object,
  paystackId as positiveId,
  readPaystackResponse as parse,
} from "./response.ts";

export type PaystackRefundInput = {
  /** These must come from a previously verified and account-bound payment. */
  transactionId: string;
  transactionReference: string;
  amount: { amount: number; currency: string };
  /** A durable, unique identity for the already-reserved refund. */
  requestKey: string;
};
export type PaystackRefundClientOptions = {
  scope: PaymentProviderScope;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
};
type ProviderStatus = "pending" | "processing" | "needs-attention" | "failed" | "processed";
type Observation = {
  status: "observed";
  refundId: string;
  providerStatus: ProviderStatus;
  reference: string;
};
const currencies = new Set(["GHS", "KES", "NGN", "ZAR", "USD"]);
function providerStatus(value: unknown): value is ProviderStatus {
  return (
    value === "pending" ||
    value === "processing" ||
    value === "needs-attention" ||
    value === "failed" ||
    value === "processed"
  );
}
function valid(input: PaystackRefundInput) {
  return (
    typeof input.transactionId === "string" &&
    positiveId(input.transactionId) === input.transactionId &&
    typeof input.transactionReference === "string" &&
    /^[a-zA-Z0-9.=-]{1,100}$/.test(input.transactionReference) &&
    typeof input.requestKey === "string" &&
    input.requestKey.length >= 12 &&
    input.requestKey.length <= 256 &&
    /^[a-zA-Z0-9_-]+$/.test(input.requestKey) &&
    !!input.amount &&
    Number.isSafeInteger(input.amount.amount) &&
    input.amount.amount > 0 &&
    currencies.has(input.amount.currency)
  );
}
/** Server-only. The caller must authorize and durably reserve the refund, bind credentials to
 * the verified original payment and reconcile uncertain submissions without reissuing them. */
export function createPaystackRefundClient(options: PaystackRefundClientOptions) {
  const scope = { ...options.scope };
  const apiKey = options.apiKey;
  const integration = Number(scope.account);
  if (
    !scope.marketplace.trim() ||
    !/^[1-9][0-9]*$/.test(scope.account) ||
    !Number.isSafeInteger(integration) ||
    String(integration) !== scope.account ||
    !["test", "live"].includes(scope.environment) ||
    ![`sk_${scope.environment}_`, `rk_${scope.environment}_`].some(
      (prefix) => apiKey.startsWith(prefix) && apiKey.length > prefix.length,
    )
  ) {
    throw new Error("Invalid Paystack account configuration");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  function referenceFor(requestKey: string): string {
    if (
      typeof requestKey !== "string" ||
      requestKey.length < 12 ||
      requestKey.length > 256 ||
      !/^[a-zA-Z0-9_-]+$/.test(requestKey)
    ) {
      throw new Error("Invalid refund request key");
    }
    return createHash("sha256")
      .update(
        JSON.stringify([
          "tancommerce-paystack-refund-v1",
          scope.marketplace,
          scope.account,
          scope.environment,
          requestKey,
        ]),
      )
      .digest("hex");
  }
  async function request(path: string, init: RequestInit) {
    return parse(
      await fetcher(`https://api.paystack.co${path}`, {
        ...init,
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
  function observation(
    value: unknown,
    input: PaystackRefundInput,
    reference: string,
    submitted: boolean,
  ): Observation | null {
    if (!object(value)) {
      return null;
    }
    const transaction = value.transaction;
    const transactionMatches = submitted
      ? object(transaction) &&
        positiveId(transaction.id) === input.transactionId &&
        transaction.reference === input.transactionReference &&
        transaction.domain === scope.environment &&
        transaction.currency === input.amount.currency
      : positiveId(transaction) === input.transactionId;
    const refundId = positiveId(value.id);
    if (
      !transactionMatches ||
      !refundId ||
      value.integration !== integration ||
      value.domain !== scope.environment ||
      value.reference !== reference ||
      value.amount !== input.amount.amount ||
      value.currency !== input.amount.currency ||
      !providerStatus(value.status)
    ) {
      return null;
    }
    return {
      status: "observed",
      refundId,
      providerStatus: value.status,
      reference,
    };
  }
  return {
    referenceFor,
    async submitOnce(
      value: PaystackRefundInput,
    ): Promise<Observation | { status: "not_started" | "unknown" }> {
      const input = { ...value, amount: { ...value.amount } };
      if (!valid(input)) {
        return { status: "not_started" };
      }
      const reference = referenceFor(input.requestKey);
      try {
        const result = await request("/refund", {
          method: "POST",
          body: JSON.stringify({
            transaction: input.transactionReference,
            amount: input.amount.amount,
            currency: input.amount.currency,
            reference,
          }),
        });
        return (
          (object(result) &&
            result.status === true &&
            observation(result.data, input, reference, true)) || { status: "unknown" }
        );
      } catch {
        return { status: "unknown" };
      }
    },
    async inspect(value: PaystackRefundInput): Promise<Observation | { status: "unresolved" }> {
      const input = { ...value, amount: { ...value.amount } };
      if (!valid(input)) {
        return { status: "unresolved" };
      }
      const reference = referenceFor(input.requestKey);
      try {
        const result = await request(`/refund?reference=${reference}`, { method: "GET" });
        if (
          !object(result) ||
          result.status !== true ||
          !Array.isArray(result.data) ||
          result.data.length !== 1 ||
          !object(result.meta) ||
          result.meta.total !== 1 ||
          result.meta.page !== 1 ||
          result.meta.pageCount !== 1
        ) {
          return { status: "unresolved" };
        }
        return observation(result.data[0], input, reference, false) ?? { status: "unresolved" };
      } catch {
        return { status: "unresolved" };
      }
    },
  };
}

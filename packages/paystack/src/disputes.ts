import type { PaymentProviderScope } from "tancommerce/payment-provider";
import { isPaystackObject, paystackId, readPaystackResponse } from "./response.ts";

export type PaystackDisputeClientOptions = {
  scope: PaymentProviderScope;
  apiKey: string;
  /** Verify that these credentials belong to this specific account and environment. */
  assertAccount: (scope: PaymentProviderScope) => boolean | Promise<boolean>;
  fetch?: typeof globalThis.fetch;
};
export type PaystackDisputeExpectation = {
  disputeId: string;
  transactionId: string;
  reference: string;
  amount: { amount: number; currency: string };
};
type DisputeStatus =
  | "awaiting-merchant-feedback"
  | "awaiting-bank-feedback"
  | "pending"
  | "resolved";
const currencies = new Set(["GHS", "KES", "NGN", "ZAR", "USD"]);
function isDisputeStatus(value: unknown): value is DisputeStatus {
  return (
    value === "awaiting-merchant-feedback" ||
    value === "awaiting-bank-feedback" ||
    value === "pending" ||
    value === "resolved"
  );
}

/** Read-only server-side observation; the caller owns authenticated intake and durable processing. */
export function createPaystackDisputeClient(options: PaystackDisputeClientOptions) {
  const scope = { ...options.scope };
  const integration = Number(scope.account);
  const apiKey = options.apiKey;
  if (
    !scope.marketplace.trim() ||
    !/^[1-9][0-9]*$/.test(scope.account) ||
    !Number.isSafeInteger(integration) ||
    String(integration) !== scope.account ||
    !["test", "live"].includes(scope.environment) ||
    typeof options.assertAccount !== "function" ||
    ![`sk_${scope.environment}_`, `rk_${scope.environment}_`].some(
      (prefix) => apiKey.startsWith(prefix) && apiKey.length > prefix.length,
    )
  ) {
    throw new Error("Invalid Paystack dispute configuration");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  const assertAccount = options.assertAccount;
  return Object.freeze({
    async inspect(
      expected: PaystackDisputeExpectation,
    ): Promise<
      | { status: "unresolved" }
      | { status: "observed"; disputeId: string; providerStatus: DisputeStatus; updatedAt: string }
    > {
      const request = { ...expected, amount: { ...expected.amount } };
      if (
        paystackId(request.disputeId) !== request.disputeId ||
        paystackId(request.transactionId) !== request.transactionId ||
        !/^[a-zA-Z0-9.=-]{1,100}$/.test(request.reference) ||
        !Number.isSafeInteger(request.amount.amount) ||
        request.amount.amount <= 0 ||
        !currencies.has(request.amount.currency)
      ) {
        return { status: "unresolved" };
      }
      try {
        if ((await assertAccount({ ...scope })) !== true) {
          return { status: "unresolved" };
        }
        const response = await fetcher(`https://api.paystack.co/dispute/${request.disputeId}`, {
          method: "GET",
          headers: { authorization: `Bearer ${apiKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        const result = await readPaystackResponse(response);
        if (result.status !== true || !isPaystackObject(result.data)) {
          return { status: "unresolved" };
        }
        const dispute = result.data;
        if (!isPaystackObject(dispute.transaction)) {
          return { status: "unresolved" };
        }
        const transaction = dispute.transaction;
        if (
          paystackId(dispute.id) !== request.disputeId ||
          dispute.domain !== scope.environment ||
          (dispute.integration !== undefined && dispute.integration !== integration) ||
          !isDisputeStatus(dispute.status) ||
          paystackId(transaction.id) !== request.transactionId ||
          transaction.domain !== scope.environment ||
          transaction.reference !== request.reference ||
          transaction.amount !== request.amount.amount ||
          transaction.currency !== request.amount.currency
        ) {
          return { status: "unresolved" };
        }
        const updatedAt = "updatedAt" in dispute ? dispute.updatedAt : undefined;
        if (
          typeof updatedAt !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(updatedAt) ||
          !Number.isFinite(Date.parse(updatedAt)) ||
          new Date(updatedAt).toISOString() !== updatedAt
        ) {
          return { status: "unresolved" };
        }
        return {
          status: "observed",
          disputeId: request.disputeId,
          providerStatus: dispute.status,
          updatedAt,
        };
      } catch {
        return { status: "unresolved" };
      }
    },
  });
}

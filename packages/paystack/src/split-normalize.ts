import type { WebhookEvent } from "tancommerce/payment-provider";
import { paystackId } from "./response.ts";

type Fields = {
  id?: unknown;
  status?: unknown;
  reference?: unknown;
  amount?: unknown;
  currency?: unknown;
  domain?: unknown;
  split?: unknown;
  formula?: unknown;
  shares?: unknown;
  type?: unknown;
  bearer_type?: unknown;
  integration?: unknown;
  subaccounts?: unknown;
  paystack?: unknown;
  subaccount_code?: unknown;
  share?: unknown;
};
function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Project only the bounded fields needed to reconcile a signed dynamic flat split. */
export function normalizePaystackSplit(
  data: unknown,
): NonNullable<WebhookEvent["paystackSplitEvidence"]> | null {
  if (
    !object(data) ||
    data.status !== "success" ||
    typeof data.reference !== "string" ||
    !/^[a-zA-Z0-9.=-]{1,100}$/.test(data.reference) ||
    !amount(data.amount) ||
    data.amount === 0 ||
    typeof data.currency !== "string" ||
    !["GHS", "NGN", "ZAR", "USD"].includes(data.currency) ||
    (data.domain !== undefined && data.domain !== "test" && data.domain !== "live") ||
    !object(data.split)
  ) {
    return null;
  }
  const paymentId = paystackId(data.id);
  const { formula, shares } = data.split;
  if (
    !paymentId ||
    !object(formula) ||
    !object(shares) ||
    formula.type !== "flat" ||
    formula.bearer_type !== "account" ||
    !amount(formula.integration) ||
    formula.integration === 0 ||
    !Array.isArray(formula.subaccounts) ||
    !Array.isArray(shares.subaccounts) ||
    formula.subaccounts.length < 2 ||
    formula.subaccounts.length > 100 ||
    formula.subaccounts.length !== shares.subaccounts.length ||
    !amount(shares.paystack) ||
    !amount(shares.integration)
  ) {
    return null;
  }
  const allocated = new Map<string, number>();
  for (const item of formula.subaccounts) {
    if (
      !object(item) ||
      typeof item.subaccount_code !== "string" ||
      !/^ACCT_[a-zA-Z0-9]+$/.test(item.subaccount_code) ||
      !amount(item.share) ||
      item.share === 0 ||
      allocated.has(item.subaccount_code)
    ) {
      return null;
    }
    allocated.set(item.subaccount_code, item.share);
  }
  const seen = new Set<string>();
  let total = BigInt(shares.paystack) + BigInt(shares.integration);
  for (const item of shares.subaccounts) {
    if (
      !object(item) ||
      typeof item.subaccount_code !== "string" ||
      seen.has(item.subaccount_code) ||
      !amount(item.amount) ||
      allocated.get(item.subaccount_code) !== item.amount
    ) {
      return null;
    }
    seen.add(item.subaccount_code);
    total += BigInt(item.amount);
  }
  if (total !== BigInt(data.amount)) {
    return null;
  }
  const result: NonNullable<WebhookEvent["paystackSplitEvidence"]> = {
    reference: data.reference,
    paymentId,
    amount: data.amount,
    currency: data.currency,
    integration: String(formula.integration),
    fee: shares.paystack,
    platformNet: shares.integration,
    sellers: [...allocated]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([subaccount, share]) => ({ subaccount, amount: share })),
  };
  if (data.domain === "test" || data.domain === "live") {
    result.environment = data.domain;
  }
  return result;
}

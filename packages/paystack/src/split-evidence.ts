import type { PaymentProviderScope, WebhookVerifyInput } from "tancommerce/payment-provider";
import { paystackId } from "./response.ts";
import { createPaystackWebhookVerifier } from "./webhook.ts";
import type { PaystackWebhookOptions } from "./webhook.ts";

type ExpectedSplit = {
  reference: string;
  amount: number;
  currency: string;
  platformAmount: number;
  sellers: ReadonlyArray<{ subaccount: string; amount: number }>;
};
type SplitFields = {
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
function object(value: unknown): value is SplitFields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isList(value: unknown): boolean {
  return Array.isArray(value);
}
function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Authenticated split evidence only. Caller must also independently verify the payment itself. */
export async function verifyPaystackSplitEvent(value: {
  scope: PaymentProviderScope;
  expected: ExpectedSplit;
  webhook: PaystackWebhookOptions;
  input: WebhookVerifyInput;
}): Promise<
  | { status: "unavailable" }
  | { status: "matched"; paymentId: string; fee: number; platformNet: number }
> {
  const unavailable = { status: "unavailable" as const };
  try {
    const scope = { ...value.scope };
    const expected = structuredClone(value.expected);
    if (
      !scope.marketplace ||
      !/^[1-9][0-9]*$/.test(scope.account) ||
      !Number.isSafeInteger(Number(scope.account)) ||
      !["test", "live"].includes(scope.environment) ||
      !/^[a-zA-Z0-9.=-]{1,100}$/.test(expected.reference) ||
      !["GHS", "NGN", "ZAR", "USD"].includes(expected.currency) ||
      !amount(expected.amount) ||
      expected.amount === 0 ||
      !amount(expected.platformAmount) ||
      !isList(expected.sellers) ||
      expected.sellers.length < 2 ||
      expected.sellers.length > 100
    ) {
      return unavailable;
    }
    const sellers = new Map<string, number>();
    let total = BigInt(expected.platformAmount);
    for (const seller of expected.sellers) {
      if (
        !seller ||
        !/^ACCT_[a-zA-Z0-9]+$/.test(seller.subaccount) ||
        !amount(seller.amount) ||
        seller.amount === 0 ||
        sellers.has(seller.subaccount)
      ) {
        return unavailable;
      }
      sellers.set(seller.subaccount, seller.amount);
      total += BigInt(seller.amount);
    }
    if (total !== BigInt(expected.amount)) {
      return unavailable;
    }
    const event = await createPaystackWebhookVerifier(value.webhook)(value.input);
    if (
      !event ||
      event.type !== "charge.success" ||
      event.reference !== expected.reference ||
      !object(event.data)
    ) {
      return unavailable;
    }
    const data = event.data;
    const paymentId = paystackId(data.id);
    if (
      !paymentId ||
      data.status !== "success" ||
      data.reference !== expected.reference ||
      data.amount !== expected.amount ||
      data.currency !== expected.currency ||
      (data.domain !== undefined && data.domain !== scope.environment) ||
      !object(data.split)
    ) {
      return unavailable;
    }
    const { formula, shares } = data.split;
    if (
      !object(formula) ||
      !object(shares) ||
      formula.type !== "flat" ||
      formula.bearer_type !== "account" ||
      formula.integration !== Number(scope.account) ||
      !Array.isArray(formula.subaccounts) ||
      !Array.isArray(shares.subaccounts) ||
      formula.subaccounts.length !== sellers.size ||
      shares.subaccounts.length !== sellers.size ||
      !amount(shares.paystack) ||
      !amount(shares.integration) ||
      BigInt(shares.paystack) + BigInt(shares.integration) !== BigInt(expected.platformAmount)
    ) {
      return unavailable;
    }
    const formulaSeen = new Set<string>();
    for (const item of formula.subaccounts) {
      if (
        !object(item) ||
        typeof item.subaccount_code !== "string" ||
        formulaSeen.has(item.subaccount_code) ||
        sellers.get(item.subaccount_code) !== item.share
      ) {
        return unavailable;
      }
      formulaSeen.add(item.subaccount_code);
    }
    const sharesSeen = new Set<string>();
    for (const item of shares.subaccounts) {
      if (
        !object(item) ||
        typeof item.subaccount_code !== "string" ||
        sharesSeen.has(item.subaccount_code) ||
        sellers.get(item.subaccount_code) !== item.amount
      ) {
        return unavailable;
      }
      sharesSeen.add(item.subaccount_code);
    }
    return { status: "matched", paymentId, fee: shares.paystack, platformNet: shares.integration };
  } catch {
    return unavailable;
  }
}

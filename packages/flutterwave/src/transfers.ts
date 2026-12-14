import { createFlutterwaveTokenSource } from "./oauth.ts";
import type { FlutterwaveTokenSourceOptions } from "./oauth.ts";

export type FlutterwaveTransferInput = {
  sellerId: string;
  recipientId: string;
  senderId: string;
  reference: string;
  idempotencyKey: string;
  narration: string;
  amount: { amount: number; currency: string };
};
export type FlutterwaveTransferWindow = { from: string; to: string };
type TransferStatus = "NEW" | "PENDING" | "FAILED" | "SUCCESSFUL" | "CANCELLED" | "INITIATED";
type TransferObservation = {
  status: "observed";
  transferId: string;
  reference: string;
  providerStatus: TransferStatus;
  amount: { amount: number; currency: string };
};
type ProviderResponse = { status?: unknown; data?: unknown };
type TransferRecord = {
  id?: unknown;
  reference?: unknown;
  status?: unknown;
  source_currency?: unknown;
  destination_currency?: unknown;
  amount?: unknown;
  recipient?: unknown;
  sender?: unknown;
  payment_information?: unknown;
  created_datetime?: unknown;
};
type ProviderLink = { id?: unknown; recipient_id?: unknown; sender_id?: unknown };
type TransferPage = { cursor?: unknown; transfers?: unknown };
type TransferCursor = { has_more_items?: unknown; next?: unknown };
export const flutterwaveSandboxTransferScenarioKeys = [
  "scenario:successful",
  "scenario:reversed",
  "scenario:failed",
  "scenario:account_verification_failed",
  "scenario:transfer_amount_below_limit",
  "scenario:transfer_amount_exceeds_limit",
  "scenario:daily_transfer_limit_exceeded",
  "scenario:monthly_transfer_limit_exceeded",
  "scenario:disabled_transfer",
  "scenario:duplicate_reference",
  "scenario:insufficient_balance",
  "scenario:payout_creation_failed",
] as const;
export type FlutterwaveSandboxTransferScenarioKey =
  (typeof flutterwaveSandboxTransferScenarioKeys)[number];
const sandboxTransferScenarioKeys = new Set<string>(flutterwaveSandboxTransferScenarioKeys);
const id = /^[a-zA-Z0-9_.:-]{1,256}$/;
const providerId = /^[a-zA-Z0-9_-]{1,128}$/;
const reference = /^[a-zA-Z0-9-]{6,42}$/;
const idempotencyKey = /^[a-zA-Z0-9_-]{12,255}$/;

function isObject<T>(value: T): value is T & object {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isProviderResponse(value: unknown): value is ProviderResponse {
  return isObject(value);
}
function isTransferRecord(value: unknown): value is TransferRecord {
  return isObject(value);
}
function isProviderLink(value: unknown): value is ProviderLink {
  return isObject(value);
}
function isTransferPage(value: unknown): value is TransferPage {
  return isObject(value);
}
function isTransferCursor(value: unknown): value is TransferCursor {
  return isObject(value);
}
function transferStatus(value: unknown): value is TransferStatus {
  return (
    value === "NEW" ||
    value === "PENDING" ||
    value === "FAILED" ||
    value === "SUCCESSFUL" ||
    value === "CANCELLED" ||
    value === "INITIATED"
  );
}
function exactAmount(value: unknown): number | null {
  if (!isObject(value) || !("source" in value) || typeof value.source !== "string") {
    return null;
  }
  if (!/^[1-9][0-9]{0,8}$/.test(value.source)) {
    return null;
  }
  const amount = Number(value.source);
  return Number.isSafeInteger(amount) ? amount : null;
}
function valid<T extends FlutterwaveTransferInput>(
  input: T,
  currencies: ReadonlySet<string>,
): boolean {
  if (!isObject(input)) {
    return false;
  }
  if (
    !("sellerId" in input) ||
    typeof input.sellerId !== "string" ||
    !("recipientId" in input) ||
    typeof input.recipientId !== "string" ||
    !("senderId" in input) ||
    typeof input.senderId !== "string" ||
    !("reference" in input) ||
    typeof input.reference !== "string" ||
    !("idempotencyKey" in input) ||
    typeof input.idempotencyKey !== "string" ||
    !("narration" in input) ||
    typeof input.narration !== "string" ||
    !("amount" in input) ||
    !isObject(input.amount) ||
    !("amount" in input.amount) ||
    typeof input.amount.amount !== "number" ||
    !("currency" in input.amount) ||
    typeof input.amount.currency !== "string"
  ) {
    return false;
  }
  return (
    id.test(input.sellerId) &&
    providerId.test(input.recipientId) &&
    providerId.test(input.senderId) &&
    reference.test(input.reference) &&
    idempotencyKey.test(input.idempotencyKey) &&
    input.narration.length >= 1 &&
    input.narration.length <= 180 &&
    Number.isSafeInteger(input.amount.amount) &&
    input.amount.amount > 0 &&
    input.amount.amount <= 999_999_999 &&
    currencies.has(input.amount.currency)
  );
}
async function parse(response: Response): Promise<ProviderResponse> {
  if (!response.ok || !response.body) {
    throw new Error("response unavailable");
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) {
        break;
      }
      length += part.value.byteLength;
      if (length > 1_048_576) {
        void reader.cancel().catch(() => {});
        throw new Error("response too large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const data: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    (key: string, value: unknown, context?: { source?: string }) =>
      key === "value" && typeof value === "number" ? { source: context?.source } : value,
  );
  if (!isProviderResponse(data)) {
    throw new Error("invalid response");
  }
  return data;
}
function amountOf(value: unknown): number | null {
  if (!isObject(value) || !("value" in value)) {
    return null;
  }
  return exactAmount(value.value);
}
function recipientFrom(value: unknown): string | null {
  if (!isProviderLink(value)) {
    return null;
  }
  if (typeof value.id === "string" && providerId.test(value.id)) {
    return value.id;
  }
  if (typeof value.recipient_id === "string" && providerId.test(value.recipient_id)) {
    return value.recipient_id;
  }
  return null;
}
function senderFrom(value: unknown): string | null {
  if (!isProviderLink(value)) {
    return null;
  }
  if (typeof value.id === "string" && providerId.test(value.id)) {
    return value.id;
  }
  if (typeof value.sender_id === "string" && providerId.test(value.sender_id)) {
    return value.sender_id;
  }
  return null;
}
function currencyFrom(value: unknown, field: "source_currency" | "destination_currency") {
  if (!isObject(value)) {
    return null;
  }
  const currency =
    field === "source_currency"
      ? "source_currency" in value
        ? value.source_currency
        : undefined
      : "destination_currency" in value
        ? value.destination_currency
        : undefined;
  return typeof currency === "string" ? currency : null;
}
function observe(
  value: unknown,
  input: FlutterwaveTransferInput,
  window?: FlutterwaveTransferWindow,
): TransferObservation | null {
  if (!isTransferRecord(value)) {
    return null;
  }
  const transferId = typeof value.id === "string" && providerId.test(value.id) ? value.id : null;
  const information = value.payment_information;
  const recipient = recipientFrom(value.recipient) ?? recipientFrom(information);
  const sender = senderFrom(value.sender) ?? senderFrom(information);
  const amount = amountOf(value.amount);
  const currency =
    typeof value.destination_currency === "string"
      ? value.destination_currency
      : currencyFrom(information, "destination_currency");
  const sourceCurrency =
    typeof value.source_currency === "string"
      ? value.source_currency
      : currencyFrom(information, "source_currency");
  const createdAt =
    typeof value.created_datetime === "string" ? Date.parse(value.created_datetime) : Number.NaN;
  if (
    !transferId ||
    value.reference !== input.reference ||
    recipient !== input.recipientId ||
    sender !== input.senderId ||
    amount !== input.amount.amount ||
    currency !== input.amount.currency ||
    sourceCurrency !== input.amount.currency ||
    (window !== undefined &&
      (!Number.isFinite(createdAt) ||
        createdAt < Date.parse(window.from) ||
        createdAt > Date.parse(window.to))) ||
    !transferStatus(value.status)
  ) {
    return null;
  }
  return {
    status: "observed",
    transferId,
    reference: input.reference,
    providerStatus: value.status,
    amount: { ...input.amount },
  };
}
function validWindow<T extends FlutterwaveTransferWindow>(window: T): boolean {
  if (
    !isObject(window) ||
    !("from" in window) ||
    typeof window.from !== "string" ||
    !("to" in window) ||
    typeof window.to !== "string"
  ) {
    return false;
  }
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  return (
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    from < to &&
    to - from <= 7 * 24 * 60 * 60 * 1000 &&
    new Date(from).toISOString() === window.from &&
    new Date(to).toISOString() === window.to
  );
}

/**
 * Server-only v4 transfer operations. Callers must persist the payout intent and verify the
 * seller-to-recipient association, payment, fulfillment, account and available funds first.
 * This client does not create seller ownership proof or enable marketplace routing.
 */
export function createFlutterwaveTransferClient(
  options: FlutterwaveTokenSourceOptions & {
    verifiedCurrencies: ReadonlyArray<string>;
    /** Explicit v4 sandbox outcome simulation; rejected for live scope. */
    sandboxScenarioKey?: FlutterwaveSandboxTransferScenarioKey;
    assertAccount: (
      scope: Readonly<FlutterwaveTokenSourceOptions["scope"]>,
    ) => boolean | Promise<boolean>;
    /** Read-only check that this sender belongs to the account and funds cover amount/currency. */
    assertSenderFunding: (input: {
      scope: Readonly<FlutterwaveTokenSourceOptions["scope"]>;
      senderId: string;
      amount: { amount: number; currency: string };
    }) => boolean | Promise<boolean>;
    assertSellerRecipient: (input: {
      scope: Readonly<FlutterwaveTokenSourceOptions["scope"]>;
      sellerId: string;
      recipientId: string;
      currency: string;
    }) => boolean | Promise<boolean>;
  },
) {
  const scope = Object.freeze({ ...options.scope });
  const currencies = new Set(options.verifiedCurrencies);
  if (
    currencies.size !== options.verifiedCurrencies.length ||
    currencies.size < 1 ||
    currencies.size > 50 ||
    [...currencies].some((currency) => !/^[A-Z]{3}$/.test(currency)) ||
    (options.sandboxScenarioKey !== undefined &&
      (scope.environment !== "test" ||
        !sandboxTransferScenarioKeys.has(options.sandboxScenarioKey))) ||
    typeof options.assertAccount !== "function" ||
    typeof options.assertSenderFunding !== "function" ||
    typeof options.assertSellerRecipient !== "function"
  ) {
    throw new Error("Invalid Flutterwave transfer configuration");
  }
  const tokenSource = createFlutterwaveTokenSource({ ...options, scope });
  const fetcher = options.fetch ?? globalThis.fetch;
  const base =
    scope.environment === "test"
      ? "https://developersandbox-api.flutterwave.com"
      : "https://f4bexperience.flutterwave.com";
  async function available() {
    try {
      return (await options.assertAccount(scope)) === true;
    } catch {
      return false;
    }
  }
  async function recipientAvailable(input: FlutterwaveTransferInput) {
    try {
      return (
        (await options.assertSellerRecipient({
          scope,
          sellerId: input.sellerId,
          recipientId: input.recipientId,
          currency: input.amount.currency,
        })) === true
      );
    } catch {
      return false;
    }
  }
  async function senderFundingAvailable(input: FlutterwaveTransferInput) {
    try {
      return (
        (await options.assertSenderFunding({
          scope,
          senderId: input.senderId,
          amount: { ...input.amount },
        })) === true
      );
    } catch {
      return false;
    }
  }
  async function request(
    path: string,
    init: RequestInit,
    token: string,
  ): Promise<ProviderResponse> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    headers.set("content-type", "application/json");
    return parse(
      await fetcher(`${base}${path}`, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
  return Object.freeze({
    scope,
    async checkConnection() {
      if (!(await available())) {
        throw new Error("Flutterwave connection could not be verified");
      }
      await tokenSource.checkConnection();
      return { status: "authenticated" as const };
    },
    async submitOnce(
      value: FlutterwaveTransferInput,
    ): Promise<TransferObservation | { status: "not_started" | "unknown" }> {
      if (!valid(value, currencies)) {
        return { status: "not_started" };
      }
      const input = Object.freeze({ ...value, amount: Object.freeze({ ...value.amount }) });
      try {
        if (!(await available()) || !(await recipientAvailable(input))) {
          return { status: "not_started" };
        }
        const token = await tokenSource.getToken();
        // Last read-only host gate before this one-shot operation sends money.
        if (!(await senderFundingAvailable(input))) {
          return { status: "not_started" };
        }
        const traceId = `tcflw-${input.idempotencyKey.slice(0, 120)}`;
        const headers = new Headers({
          "x-idempotency-key": input.idempotencyKey,
          "x-trace-id": traceId,
        });
        if (options.sandboxScenarioKey !== undefined) {
          headers.set("x-scenario-key", options.sandboxScenarioKey);
        }
        const result = await request(
          "/transfers",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              action: "instant",
              reference: input.reference,
              narration: input.narration,
              payment_instruction: {
                source_currency: input.amount.currency,
                destination_currency: input.amount.currency,
                amount: { value: input.amount.amount, applies_to: "destination_currency" },
                recipient_id: input.recipientId,
                sender_id: input.senderId,
              },
            }),
          },
          token,
        );
        return result.status === "success"
          ? (observe(result.data, input) ?? { status: "unknown" as const })
          : { status: "unknown" as const };
      } catch {
        return { status: "unknown" };
      }
    },
    async inspectByReference(
      value: FlutterwaveTransferInput,
      window: FlutterwaveTransferWindow,
    ): Promise<TransferObservation | { status: "unresolved" }> {
      if (!valid(value, currencies) || !validWindow(window)) {
        return { status: "unresolved" };
      }
      const input = Object.freeze({ ...value, amount: Object.freeze({ ...value.amount }) });
      const searchWindow = Object.freeze({ ...window });
      try {
        if (!(await available()) || !(await recipientAvailable(input))) {
          return { status: "unresolved" };
        }
        const token = await tokenSource.getToken();
        const found: Array<TransferObservation> = [];
        let cursor: string | undefined;
        const tracePrefix = `tcflw-read-${crypto.randomUUID()}`;
        for (let page = 0; page < 10; page += 1) {
          const query = new URLSearchParams({
            from: searchWindow.from,
            to: searchWindow.to,
            size: "100",
            recipient_id: input.recipientId,
            sender_id: input.senderId,
            source_currency: input.amount.currency,
            destination_currency: input.amount.currency,
          });
          if (cursor) {
            query.set("next", cursor);
          }
          const result = await request(
            `/transfers?${query}`,
            { method: "GET", headers: { "x-trace-id": `${tracePrefix}-${page}` } },
            token,
          );
          if (result.status !== "success" || !isTransferPage(result.data)) {
            return { status: "unresolved" };
          }
          if (!isTransferCursor(result.data.cursor) || !Array.isArray(result.data.transfers)) {
            return { status: "unresolved" };
          }
          if (typeof result.data.cursor.has_more_items !== "boolean") {
            return { status: "unresolved" };
          }
          for (const candidate of result.data.transfers) {
            if (!isTransferRecord(candidate) || candidate.reference !== input.reference) {
              continue;
            }
            const observed = observe(candidate, input, searchWindow);
            if (!observed) {
              return { status: "unresolved" };
            }
            found.push(observed);
          }
          if (!result.data.cursor.has_more_items) {
            return found.length === 1 ? found[0] : { status: "unresolved" };
          }
          if (typeof result.data.cursor.next !== "string" || !result.data.cursor.next) {
            return { status: "unresolved" };
          }
          cursor = result.data.cursor.next;
        }
        return { status: "unresolved" };
      } catch {
        return { status: "unresolved" };
      }
    },
  });
}

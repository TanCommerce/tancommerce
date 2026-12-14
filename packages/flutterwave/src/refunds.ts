import { createHash } from "node:crypto";
import { createFlutterwaveTokenSource } from "./oauth.ts";
import type { FlutterwaveTokenSourceOptions } from "./oauth.ts";

type RefundReason =
  | "duplicate"
  | "fraudulent"
  | "requested_by_customer"
  | "expired_uncaptured_charge";
export type FlutterwaveRefundInput = {
  chargeId: string;
  amount: { amount: number; currency: string };
  reason: RefundReason;
  requestId: string;
};
type ProviderStatus =
  | "pending"
  | "requires_action"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "completed"
  | "new";
type Observed = { status: "observed"; refundId: string; providerStatus: ProviderStatus };
type ProviderData = {
  status?: unknown;
  data?: unknown;
  id?: unknown;
  charge_id?: unknown;
  amount_refunded?: unknown;
  reason?: unknown;
  meta?: unknown;
  created_datetime?: unknown;
  page_info?: unknown;
  total?: unknown;
  current_page?: unknown;
  total_pages?: unknown;
};
const ids = /^[a-zA-Z0-9_-]{1,128}$/;
const supportedCurrencies = new Set(["NGN", "GHS", "KES", "ZAR", "USD", "EUR", "GBP"]);
const reasons = new Set([
  "duplicate",
  "fraudulent",
  "requested_by_customer",
  "expired_uncaptured_charge",
]);
const statuses = new Set([
  "pending",
  "requires_action",
  "succeeded",
  "failed",
  "cancelled",
  "completed",
  "new",
]);
function isObject(value: unknown): value is ProviderData {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function hasRefundMarker(value: unknown, marker: string) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "tancommerce_refund_key" in value &&
    value.tancommerce_refund_key === marker
  );
}
function isProviderStatus(value: unknown): value is ProviderStatus {
  return typeof value === "string" && statuses.has(value);
}
function valid(input: FlutterwaveRefundInput) {
  return (
    typeof input.chargeId === "string" &&
    ids.test(input.chargeId) &&
    typeof input.requestId === "string" &&
    /^[a-zA-Z0-9_-]{12,128}$/.test(input.requestId) &&
    reasons.has(input.reason) &&
    supportedCurrencies.has(input.amount.currency) &&
    Number.isSafeInteger(input.amount.amount) &&
    input.amount.amount > 0 &&
    input.amount.amount <= 99_999_999
  );
}
function decimal(amount: number) {
  return `${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")}`;
}
export function supportsRawNumberSource(): boolean {
  try {
    return (
      JSON.parse(
        "0.29",
        (_key: string, _value: unknown, context?: { source?: string }) => context?.source,
      ) === "0.29"
    );
  } catch {
    return false;
  }
}
export function exactMinor(source: unknown): number | null {
  if (!isObject(source) || !("source" in source) || typeof source.source !== "string") {
    return null;
  }
  const match = /^(0|[1-9][0-9]{0,6})(?:\.([0-9]{1,2}))?$/.exec(source.source);
  if (!match) {
    return null;
  }
  const result = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return result <= 99_999_999n ? Number(result) : null;
}
async function parse(response: Response): Promise<ProviderData> {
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
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const data: unknown = JSON.parse(
    text,
    (key: string, value: unknown, context?: { source?: string }) => {
      if (key === "amount_refunded" && typeof value === "number") {
        return { source: context?.source };
      }
      if (["total", "current_page", "total_pages"].includes(key) && typeof value === "number") {
        return /^[0-9]+$/.test(context?.source ?? "") && Number.isSafeInteger(value) ? value : null;
      }
      return value;
    },
  );
  if (!isObject(data)) {
    throw new Error("invalid response");
  }
  return data;
}
function observation(
  payload: ProviderData,
  expected: FlutterwaveRefundInput,
  expectedId?: string,
  expectedMarker?: string,
): Observed | null {
  if (payload.status !== "success" || !isObject(payload.data)) {
    return null;
  }
  const data = payload.data;
  if (
    typeof data.id !== "string" ||
    !ids.test(data.id) ||
    (expectedId && data.id !== expectedId) ||
    data.charge_id !== expected.chargeId ||
    data.reason !== expected.reason ||
    exactMinor(data.amount_refunded) !== expected.amount.amount ||
    (expectedMarker !== undefined && !hasRefundMarker(data.meta, expectedMarker)) ||
    !isProviderStatus(data.status)
  ) {
    return null;
  }
  return { status: "observed", refundId: data.id, providerStatus: data.status };
}

export type FlutterwaveRefundWindow = { from: string; to: string };
function validWindow(window: FlutterwaveRefundWindow) {
  if (typeof window.from !== "string" || typeof window.to !== "string") {
    return false;
  }
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  return (
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    from < to &&
    to - from <= 90 * 24 * 60 * 60 * 1000 &&
    new Date(from).toISOString() === window.from &&
    new Date(to).toISOString() === window.to
  );
}
function refundPageInfo(payload: ProviderData) {
  if (!isObject(payload.meta) || !isObject(payload.meta.page_info)) {
    return null;
  }
  const info = payload.meta.page_info;
  if (
    typeof info.total !== "number" ||
    typeof info.current_page !== "number" ||
    typeof info.total_pages !== "number" ||
    !Number.isSafeInteger(info.total) ||
    !Number.isSafeInteger(info.current_page) ||
    !Number.isSafeInteger(info.total_pages) ||
    info.total < 0 ||
    info.current_page < 1 ||
    info.total_pages < 0
  ) {
    return null;
  }
  return {
    total: info.total,
    currentPage: info.current_page,
    totalPages: info.total_pages,
  };
}

/**
 * Low-level server-only adapter. The caller must authorize and durably reserve the exact refund,
 * bind credentials to the merchant, and reconcile the original request after uncertainty. A
 * provider observation does not prove a final refund or seller recovery.
 */
export function createFlutterwaveRefundClient(options: FlutterwaveTokenSourceOptions) {
  const environment = options.scope.environment;
  const tokenSource = createFlutterwaveTokenSource(options);
  const fetcher = options.fetch ?? globalThis.fetch;
  const base =
    environment === "test"
      ? "https://developersandbox-api.flutterwave.com"
      : "https://f4bexperience.flutterwave.com";
  async function getToken(): Promise<string | null> {
    try {
      return await tokenSource.getToken();
    } catch {
      return null;
    }
  }
  async function request(path: string, init: RequestInit, token: string): Promise<ProviderData> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    headers.set("content-type", "application/json");
    const response = await fetcher(`${base}${path}`, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    return parse(response);
  }
  return {
    async submitOnce(
      value: FlutterwaveRefundInput,
    ): Promise<Observed | { status: "not_started" | "unknown" }> {
      const input = { ...value, amount: { ...value.amount } };
      if (!valid(input) || !supportsRawNumberSource()) {
        return { status: "not_started" };
      }
      const token = await getToken();
      if (!token) {
        return { status: "not_started" };
      }
      try {
        const marker = hash(JSON.stringify(["tancommerce/flutterwave/refund/v1", input.requestId]));
        const body = `{"amount":${decimal(input.amount.amount)},"charge_id":${JSON.stringify(input.chargeId)},"reason":${JSON.stringify(input.reason)},"meta":{"tancommerce_refund_key":${JSON.stringify(marker)}}}`;
        const result = await request(
          "/refunds",
          { method: "POST", headers: { "x-idempotency-key": input.requestId }, body },
          token,
        );
        return observation(result, input) ?? { status: "unknown" };
      } catch {
        return { status: "unknown" };
      }
    },
    async inspect(
      value: FlutterwaveRefundInput & { refundId: string },
    ): Promise<Observed | { status: "unavailable" }> {
      const input = { ...value, amount: { ...value.amount } };
      if (
        !valid(input) ||
        typeof input.refundId !== "string" ||
        !ids.test(input.refundId) ||
        !supportsRawNumberSource()
      ) {
        return { status: "unavailable" };
      }
      const token = await getToken();
      if (!token) {
        return { status: "unavailable" };
      }
      try {
        const result = await request(
          `/refunds/${encodeURIComponent(input.refundId)}`,
          { method: "GET" },
          token,
        );
        return observation(result, input, input.refundId) ?? { status: "unavailable" };
      } catch {
        return { status: "unavailable" };
      }
    },
    /** Read-only recovery after an uncertain POST. Missing evidence never authorizes another POST. */
    async inspectByRequest(
      value: FlutterwaveRefundInput & { window: FlutterwaveRefundWindow },
    ): Promise<Observed | { status: "unresolved" }> {
      const input = {
        chargeId: value.chargeId,
        amount: { ...value.amount },
        reason: value.reason,
        requestId: value.requestId,
        window: { ...value.window },
      };
      if (!valid(input) || !validWindow(input.window) || !supportsRawNumberSource()) {
        return { status: "unresolved" };
      }
      const token = await getToken();
      if (!token) {
        return { status: "unresolved" };
      }
      const marker = hash(JSON.stringify(["tancommerce/flutterwave/refund/v1", input.requestId]));
      const found: Array<Observed> = [];
      let expectedTotal: number | undefined;
      let expectedPages: number | undefined;
      try {
        for (let page = 1; page <= 30; page += 1) {
          const query = new URLSearchParams({
            page: String(page),
            size: "100",
            from: input.window.from,
            to: input.window.to,
          });
          const result = await request(
            `/refunds?${query}`,
            {
              method: "GET",
              headers: { "x-trace-id": `tcflw-refund-read-${crypto.randomUUID()}` },
            },
            token,
          );
          const info = refundPageInfo(result);
          if (
            result.status !== "success" ||
            !info ||
            !Array.isArray(result.data) ||
            info.currentPage !== page ||
            info.totalPages > 30 ||
            (info.totalPages === 0 && info.total !== 0) ||
            (info.totalPages > 0 && info.total < 1)
          ) {
            return { status: "unresolved" };
          }
          if (info.totalPages === 0) {
            return { status: "unresolved" };
          }
          if (expectedTotal === undefined) {
            expectedTotal = info.total;
            expectedPages = info.totalPages;
          } else if (info.total !== expectedTotal || info.totalPages !== expectedPages) {
            return { status: "unresolved" };
          }
          for (const candidate of result.data) {
            if (!isObject(candidate) || !isProviderStatus(candidate.status)) {
              return { status: "unresolved" };
            }
            if (!hasRefundMarker(candidate.meta, marker)) {
              continue;
            }
            const observed = observation(
              { status: "success", data: candidate },
              input,
              undefined,
              marker,
            );
            const createdAt =
              typeof candidate.created_datetime === "string"
                ? Date.parse(candidate.created_datetime)
                : Number.NaN;
            if (
              !observed ||
              !Number.isFinite(createdAt) ||
              createdAt < Date.parse(input.window.from) ||
              createdAt > Date.parse(input.window.to)
            ) {
              return { status: "unresolved" };
            }
            found.push(observed);
          }
          if (page === info.totalPages) {
            return found.length === 1 ? found[0] : { status: "unresolved" };
          }
        }
      } catch {
        return { status: "unresolved" };
      }
      return { status: "unresolved" };
    },
  };
}

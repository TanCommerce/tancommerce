import { createFlutterwaveTokenSource } from "./oauth.ts";
import type { FlutterwaveTokenSourceOptions } from "./oauth.ts";
import { exactMinor, supportsRawNumberSource } from "./refunds.ts";

export type FlutterwaveChargeExpectation = {
  chargeId: string;
  reference: string;
  amount: { amount: number; currency: string };
};
type ProviderStatus = "succeeded" | "pending" | "failed" | "voided";
type ProviderData = {
  status?: unknown;
  data?: unknown;
  id?: unknown;
  reference?: unknown;
  amount?: unknown;
  currency?: unknown;
  refunded?: unknown;
  meta?: unknown;
  page_info?: unknown;
  total?: unknown;
  current_page?: unknown;
  total_pages?: unknown;
};
type ChargeObservation = {
  status: "observed";
  chargeId: string;
  providerStatus: ProviderStatus;
  refunded: boolean;
};
function object(value: unknown): value is ProviderData {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function status(value: unknown): value is ProviderStatus {
  return value === "succeeded" || value === "pending" || value === "failed" || value === "voided";
}
const currencies = new Set(["NGN", "GHS", "KES", "ZAR", "USD", "EUR", "GBP"]);
async function parse(response: Response): Promise<ProviderData> {
  if (!response.ok || !response.body) {
    throw new Error("response unavailable");
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      length += chunk.value.byteLength;
      if (length > 1_048_576) {
        void reader.cancel().catch(() => {});
        throw new Error("response too large");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const result: unknown = JSON.parse(
    text,
    (key: string, value: unknown, context?: { source?: string }) => {
      if (key === "amount" && typeof value === "number") {
        return { source: context?.source };
      }
      if (["total", "current_page", "total_pages"].includes(key) && typeof value === "number") {
        return /^[0-9]+$/.test(context?.source ?? "") && Number.isSafeInteger(value) ? value : null;
      }
      return value;
    },
  );
  if (!object(result)) {
    throw new Error("invalid response");
  }
  return result;
}

function valid(input: Omit<FlutterwaveChargeExpectation, "chargeId">) {
  return (
    typeof input.reference === "string" &&
    /^[a-zA-Z0-9-]{6,42}$/.test(input.reference) &&
    Number.isSafeInteger(input.amount.amount) &&
    input.amount.amount > 0 &&
    input.amount.amount <= 99_999_999 &&
    currencies.has(input.amount.currency) &&
    supportsRawNumberSource()
  );
}
function observation(
  value: unknown,
  input: Omit<FlutterwaveChargeExpectation, "chargeId">,
  chargeId: string,
): ChargeObservation | null {
  if (
    !object(value) ||
    value.id !== chargeId ||
    value.reference !== input.reference ||
    value.currency !== input.amount.currency ||
    exactMinor(value.amount) !== input.amount.amount ||
    !status(value.status) ||
    typeof value.refunded !== "boolean"
  ) {
    return null;
  }
  return { status: "observed", chargeId, providerStatus: value.status, refunded: value.refunded };
}

/** Read-only provider observation; caller must independently bind credentials to the merchant. */
export function createFlutterwaveChargeClient(options: FlutterwaveTokenSourceOptions) {
  const tokenSource = createFlutterwaveTokenSource(options);
  const fetcher = options.fetch ?? globalThis.fetch;
  const base =
    options.scope.environment === "test"
      ? "https://developersandbox-api.flutterwave.com"
      : "https://f4bexperience.flutterwave.com";
  async function request(path: string, token: string) {
    return parse(
      await fetcher(`${base}${path}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
  async function inspectWithToken(
    input: FlutterwaveChargeExpectation,
    token: string,
  ): Promise<ChargeObservation | null> {
    const payload = await request(`/charges/${encodeURIComponent(input.chargeId)}`, token);
    return payload.status === "success" ? observation(payload.data, input, input.chargeId) : null;
  }
  return {
    async inspect(
      value: FlutterwaveChargeExpectation,
    ): Promise<
      | { status: "unresolved" }
      | { status: "observed"; chargeId: string; providerStatus: ProviderStatus; refunded: boolean }
    > {
      const input = { ...value, amount: { ...value.amount } };
      if (
        typeof input.chargeId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.chargeId) ||
        !valid(input)
      ) {
        return { status: "unresolved" };
      }
      try {
        const token = await tokenSource.getToken();
        return (await inspectWithToken(input, token)) ?? { status: "unresolved" };
      } catch {
        return { status: "unresolved" };
      }
    },
    /** Absence is unresolved and never authorizes a second payment. */
    async findByReference(
      value: Omit<FlutterwaveChargeExpectation, "chargeId">,
    ): Promise<ChargeObservation | { status: "unresolved" }> {
      const input = { ...value, amount: { ...value.amount } };
      if (!valid(input)) {
        return { status: "unresolved" };
      }
      try {
        const token = await tokenSource.getToken();
        const params = new URLSearchParams({ reference: input.reference, page: "1", size: "2" });
        const payload = await request(`/charges?${params}`, token);
        if (
          payload.status !== "success" ||
          !object(payload.meta) ||
          !object(payload.meta.page_info) ||
          payload.meta.page_info.total !== 1 ||
          payload.meta.page_info.current_page !== 1 ||
          payload.meta.page_info.total_pages !== 1 ||
          !Array.isArray(payload.data) ||
          payload.data.length !== 1 ||
          !object(payload.data[0]) ||
          typeof payload.data[0].id !== "string" ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(payload.data[0].id)
        ) {
          return { status: "unresolved" };
        }
        const chargeId = payload.data[0].id;
        const listed = observation(payload.data[0], input, chargeId);
        if (!listed) {
          return { status: "unresolved" };
        }
        const retrieved = await inspectWithToken({ ...input, chargeId }, token);
        return retrieved && JSON.stringify(retrieved) === JSON.stringify(listed)
          ? retrieved
          : { status: "unresolved" };
      } catch {
        return { status: "unresolved" };
      }
    },
  };
}

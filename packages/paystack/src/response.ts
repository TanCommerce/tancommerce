/** Provider response fields used by checkout, subaccount and refund readback. */
export type PaystackData = {
  status?: unknown;
  data?: unknown;
  meta?: unknown;
  reference?: unknown;
  authorization_url?: unknown;
  access_code?: unknown;
  id?: unknown;
  transaction?: unknown;
  amount?: unknown;
  currency?: unknown;
  domain?: unknown;
  integration?: unknown;
  managed_by_integration?: unknown;
  subaccount_code?: unknown;
  active?: unknown;
  is_verified?: unknown;
  total?: unknown;
  page?: unknown;
  pageCount?: unknown;
  payment_session_timeout?: unknown;
};
export function isPaystackObject(value: unknown): value is PaystackData {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** Accept exact provider IDs through the documented unsigned 64-bit range. */
export function paystackId(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{0,19}$/.test(value) ||
    BigInt(value) > 18_446_744_073_709_551_615n
  ) {
    return null;
  }
  return value;
}
export async function readPaystackResponse(response: Response): Promise<PaystackData> {
  if (!response.ok || !response.body) {
    throw new Error("Paystack response unavailable");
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
        throw new Error("Paystack response too large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const result: unknown = JSON.parse(
    text,
    (key: string, value: unknown, context?: { source?: string }) => {
      if (
        (key === "id" || key === "transaction") &&
        typeof value === "number" &&
        /^[0-9]+$/.test(context?.source ?? "")
      ) {
        return context?.source;
      }
      if (
        ["amount", "integration", "managed_by_integration", "total", "page", "pageCount"].includes(
          key,
        ) &&
        typeof value === "number"
      ) {
        return /^[0-9]+$/.test(context?.source ?? "") && Number.isSafeInteger(value) ? value : null;
      }
      return value;
    },
  );
  if (!isPaystackObject(result)) {
    throw new Error("Invalid Paystack response");
  }
  return result;
}

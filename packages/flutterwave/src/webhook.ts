import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookEvent, WebhookVerifyInput } from "tancommerce/payment-provider";

const identifier = /^[a-zA-Z0-9_.:-]{1,256}$/;

type FlutterwavePayload = { id?: unknown; type?: unknown; data?: unknown; reference?: unknown };

function isObject(value: unknown): value is FlutterwavePayload {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Verifies v4 flutterwave-signature over the original request bytes. */
export async function verifyFlutterwaveWebhook(
  input: WebhookVerifyInput,
): Promise<WebhookEvent | null> {
  if (
    !input.secret ||
    !input.signatureHeader ||
    !/^[A-Za-z0-9+/]{43}=$/.test(input.signatureHeader)
  ) {
    return null;
  }
  const supplied = Buffer.from(input.signatureHeader, "base64");
  if (supplied.length !== 32 || supplied.toString("base64") !== input.signatureHeader) {
    return null;
  }
  const bytes =
    typeof input.rawBody === "string"
      ? Buffer.from(input.rawBody, "utf8")
      : ArrayBuffer.isView(input.rawBody)
        ? Buffer.from(input.rawBody.buffer, input.rawBody.byteOffset, input.rawBody.byteLength)
        : Buffer.from(input.rawBody);
  if (bytes.byteLength > 1024 * 1024) {
    return null;
  }
  const expected = createHmac("sha256", input.secret).update(bytes).digest();
  if (!timingSafeEqual(supplied, expected)) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Invalid verified Flutterwave event payload");
  }
  if (
    !isObject(payload) ||
    typeof payload.id !== "string" ||
    !identifier.test(payload.id) ||
    typeof payload.type !== "string" ||
    !identifier.test(payload.type) ||
    !isObject(payload.data)
  ) {
    throw new Error("Invalid verified Flutterwave event payload");
  }
  const event: WebhookEvent = { id: payload.id, type: payload.type, data: payload.data };
  if (payload.data.reference !== undefined) {
    if (typeof payload.data.reference !== "string" || !identifier.test(payload.data.reference)) {
      throw new Error("Invalid verified Flutterwave event reference");
    }
    event.reference = payload.data.reference;
  }
  return event;
}

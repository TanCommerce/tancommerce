import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookEvent, WebhookVerifyInput } from "tancommerce/payment-provider";
import { isPaystackObject, paystackId } from "./response.ts";
import { normalizePaystackSplit } from "./split-normalize.ts";

export type PaystackWebhookOptions =
  | { scheme: "current"; previousSigningSecrets?: ReadonlyArray<string> }
  | { scheme: "legacy"; previousSecretKeys?: ReadonlyArray<string> };

type PaystackPayload = {
  event?: unknown;
  data?: unknown;
  reference?: unknown;
  id?: unknown;
  transaction?: unknown;
};
const identifier = /^[a-zA-Z0-9_.:-]{1,256}$/;
const hexSignature = /^[a-f0-9]{128}$/;

function isObject(value: unknown): value is PaystackPayload {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function signaturesMatch(expected: Buffer, signature: string): boolean {
  return hexSignature.test(signature) && timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/** The selected scheme and rotation secrets are trusted server configuration. */
export function createPaystackWebhookVerifier(options: PaystackWebhookOptions) {
  const scheme = options.scheme;
  const previous = [
    ...(scheme === "current"
      ? (options.previousSigningSecrets ?? [])
      : (options.previousSecretKeys ?? [])),
  ];
  const prefix = scheme === "current" ? "whsec_" : "sk_";
  if (
    previous.length > 8 ||
    previous.some((key) => !key.startsWith(prefix) || key.length <= prefix.length)
  ) {
    throw new Error("Invalid Paystack webhook rotation configuration");
  }
  return async (input: WebhookVerifyInput): Promise<WebhookEvent | null> => {
    if (
      scheme === "legacy" &&
      (!input.headers ||
        input.headers.has("paystack-signature") ||
        input.headers.get("x-paystack-signature") !== input.signatureHeader)
    ) {
      return null;
    }
    if (
      !input.signatureHeader ||
      input.signatureHeader.length > 4096 ||
      !input.secret.startsWith(prefix) ||
      input.secret.length <= prefix.length
    ) {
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
    const secrets = [input.secret, ...previous];
    let valid = false;
    if (scheme === "legacy") {
      for (const secret of secrets) {
        const expected = createHmac("sha512", secret).update(bytes).digest();
        valid = signaturesMatch(expected, input.signatureHeader) || valid;
      }
    } else {
      const fields = input.signatureHeader.split(",").map((entry) => entry.trim());
      const timestamps = fields.filter((entry) => entry.startsWith("t="));
      if (timestamps.length !== 1 || !/^t=\d{1,16}$/.test(timestamps[0] ?? "")) {
        return null;
      }
      const timestamp = timestamps[0].slice(2);
      const seconds = Number(timestamp);
      if (
        !Number.isSafeInteger(seconds) ||
        Math.abs(Math.floor(Date.now() / 1000) - seconds) > 300
      ) {
        return null;
      }
      const signatures = fields.flatMap((field) => {
        const match = /^v1=(whk_[a-zA-Z0-9_-]+):([a-f0-9]{128})$/.exec(field);
        return match?.[2] ? [match[2]] : [];
      });
      if (signatures.length === 0 || signatures.length > 16) {
        return null;
      }
      for (const secret of secrets) {
        const expected = createHmac("sha512", secret)
          .update(timestamp)
          .update(".")
          .update(bytes)
          .digest();
        for (const signature of signatures) {
          valid = signaturesMatch(expected, signature) || valid;
        }
      }
    }
    if (!valid) {
      return null;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new Error("Invalid verified Paystack event payload");
    }
    if (
      !isObject(payload) ||
      typeof payload.event !== "string" ||
      !identifier.test(payload.event) ||
      !isObject(payload.data)
    ) {
      throw new Error("Invalid verified Paystack event payload");
    }
    // Paystack does not document a delivery ID; preserve distinct state updates.
    const event: WebhookEvent = {
      id: `body-${createHash("sha256").update(bytes).digest("hex")}`,
      type: payload.event,
      data: payload.data,
    };
    if (payload.data.reference !== undefined && payload.data.reference !== null) {
      if (typeof payload.data.reference !== "string" || !identifier.test(payload.data.reference)) {
        throw new Error("Invalid verified Paystack event reference");
      }
      event.reference = payload.data.reference;
    }
    if (
      ["charge.dispute.create", "charge.dispute.remind", "charge.dispute.resolve"].includes(
        payload.event,
      ) &&
      isPaystackObject(payload.data) &&
      isPaystackObject(payload.data.transaction)
    ) {
      const disputeId = paystackId(payload.data.id);
      const transactionId = paystackId(payload.data.transaction.id);
      const reference = payload.data.transaction.reference;
      if (
        disputeId &&
        transactionId &&
        typeof reference === "string" &&
        /^[a-zA-Z0-9.=-]{1,100}$/.test(reference)
      ) {
        if (event.reference && event.reference !== reference) {
          throw new Error("Invalid verified Paystack dispute reference");
        }
        event.reference = reference;
        event.paystackDisputeEvidence = { disputeId, transactionId, reference };
      }
    }
    if (payload.event === "charge.success") {
      const evidence = normalizePaystackSplit(payload.data);
      if (evidence) {
        event.paystackSplitEvidence = evidence;
      }
    }
    return event;
  };
}

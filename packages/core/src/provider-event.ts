import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { providerEventCollection } from "./collections/index.ts";
import {
  paystackDisputeEvidenceSchema,
  paystackDisputeTypes,
} from "./paystack-dispute-evidence.ts";
import { paystackSplitEvidenceSchema } from "./paystack-split-evidence.ts";
import type { ProviderEventInput, ProviderEventResult } from "./index.ts";

const context = systemContext("record a verified payment provider event");
const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const verifiedEvent = z.object({
  id: identifier,
  type: identifier,
  reference: identifier.optional(),
  paystackSplitEvidence: paystackSplitEvidenceSchema.optional(),
  paystackDisputeEvidence: paystackDisputeEvidenceSchema.optional(),
});
const maxBodyBytes = 1024 * 1024;

export async function ingestProviderEvent(input: ProviderEventInput): Promise<ProviderEventResult> {
  const scope = { ...input.scope };
  const { providerId, secret, signatureHeader } = input;
  const provider = input.registry.require(scope, providerId);
  if (!identifier.safeParse(providerId).success || !secret || !signatureHeader) {
    return { status: "invalid" };
  }
  const bytes =
    typeof input.rawBody === "string"
      ? new TextEncoder().encode(input.rawBody)
      : ArrayBuffer.isView(input.rawBody)
        ? new Uint8Array(
            input.rawBody.buffer,
            input.rawBody.byteOffset,
            input.rawBody.byteLength,
          ).slice()
        : new Uint8Array(input.rawBody);
  if (bytes.byteLength > maxBodyBytes) {
    return { status: "too_large" };
  }
  const bodyDigest = createHash("sha256").update(bytes).digest("hex");
  let result;
  try {
    result = await provider.verifyWebhook({
      rawBody: bytes.slice(),
      signatureHeader,
      secret,
      headers: input.headers,
    });
  } catch {
    throw new CmsError("Provider event verification failed.", "INTERNAL");
  }
  if (!result) {
    return { status: "invalid" };
  }
  const event = verifiedEvent.safeParse(result);
  if (!event.success) {
    throw new CmsError("Verified provider event identity is invalid.", "INTERNAL");
  }
  const split = event.data.paystackSplitEvidence;
  if (
    split &&
    (providerId !== "paystack" ||
      event.data.type !== "charge.success" ||
      event.data.reference !== split.reference ||
      split.integration !== scope.account ||
      (split.environment && split.environment !== scope.environment))
  ) {
    throw new CmsError("Verified split evidence is inconsistent.", "INTERNAL");
  }
  const dispute = event.data.paystackDisputeEvidence;
  if (
    dispute &&
    (providerId !== "paystack" ||
      !paystackDisputeTypes.some((type) => type === event.data.type) ||
      event.data.reference !== dispute.reference)
  ) {
    throw new CmsError("Verified dispute correlation is inconsistent.", "INTERNAL");
  }
  const { marketplace, account, environment } = scope;
  const eventId = `provider-event-${createHash("sha256")
    .update(JSON.stringify([providerId, marketplace, account, environment, event.data.id]))
    .digest("hex")}`;
  const record = {
    provider: providerId,
    marketplace,
    account,
    environment,
    deliveryId: event.data.id,
    eventType: event.data.type,
    bodyDigest,
    processingState: "recorded",
    published: false,
  };
  if (event.data.reference) {
    Object.assign(record, { reference: event.data.reference });
  }
  if (split) {
    Object.assign(record, { paystackSplitEvidence: split });
  }
  if (dispute) {
    Object.assign(record, { paystackDisputeEvidence: dispute });
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const existing = await tx.getDocument(providerEventCollection.name, eventId);
    if (existing) {
      const existingSplit = split
        ? paystackSplitEvidenceSchema.safeParse(existing.doc.paystackSplitEvidence)
        : null;
      const existingDispute = dispute
        ? paystackDisputeEvidenceSchema.safeParse(existing.doc.paystackDisputeEvidence)
        : null;
      if (
        existing.deletedAt ||
        Object.entries(record).some(
          ([key, value]) =>
            key !== "processingState" &&
            (key === "paystackDisputeEvidence"
              ? !existingDispute?.success ||
                JSON.stringify(existingDispute.data) !== JSON.stringify(value)
              : key === "paystackSplitEvidence"
                ? !existingSplit?.success ||
                  JSON.stringify(existingSplit.data) !== JSON.stringify(value)
                : existing.doc[key] !== value),
        )
      ) {
        throw new CmsError(
          "Provider event identity conflicts with an existing delivery.",
          "CONFLICT",
        );
      }
      return { status: "recorded", eventId, duplicate: true } as const;
    }
    await commitDocument(providerEventCollection.name, eventId, record, {
      actor: "tancommerce-provider-event",
      expectedRevision: 0,
      expectedPendingVersion: 0,
      ctx: context,
    });
    return { status: "recorded", eventId, duplicate: false } as const;
  });
}

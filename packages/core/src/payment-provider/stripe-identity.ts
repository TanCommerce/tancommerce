import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";

const identitySchema = z.strictObject({
  provider: z.literal("stripe"),
  account: z.string(),
  environment: z.enum(["test", "live"]),
  reference: z.string(),
  session: z
    .string()
    .regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/)
    .optional(),
});
const legacySchema = z.object({
  stripeAccountId: z.string(),
  stripeIdempotencyKey: z.string(),
  stripeSessionId: z.string().nullish(),
  stripeSessionOptions: z.object({ livemode: z.boolean() }),
});
const emptyIdentitySchema = z.strictObject({});

export function hasProviderIdentity(value: unknown) {
  // The CMS initializes optional JSON fields to an empty object.
  return value !== null && value !== undefined && !emptyIdentitySchema.safeParse(value).success;
}

type StoredDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];

export function stripeIdentityKey(
  kind: "reference" | "session",
  account: string,
  environment: "test" | "live",
  value: string,
) {
  return createHash("sha256")
    .update(JSON.stringify(["stripe", account, environment, kind, value]))
    .digest("hex");
}

export function assertStripeIdentity(doc: StoredDocument) {
  const hasIdentity = hasProviderIdentity(doc.providerIdentity);
  if (!hasIdentity && !doc.providerReferenceKey && !doc.providerSessionKey) {
    return;
  }
  const legacy = legacySchema.safeParse(doc);
  if (!legacy.success) {
    throw new CmsError("The checkout payment identity is inconsistent.", "CONFLICT");
  }
  const expected = {
    provider: "stripe" as const,
    account: legacy.data.stripeAccountId,
    environment: legacy.data.stripeSessionOptions.livemode ? ("live" as const) : ("test" as const),
    reference: legacy.data.stripeIdempotencyKey,
    session: legacy.data.stripeSessionId || undefined,
  };
  const identity = hasIdentity
    ? identitySchema.safeParse(doc.providerIdentity)
    : identitySchema.safeParse(expected);
  if (
    !identity.success ||
    identity.data.account !== expected.account ||
    identity.data.environment !== expected.environment ||
    identity.data.reference !== expected.reference ||
    (identity.data.session ?? null) !== (expected.session ?? null) ||
    (doc.providerReferenceKey &&
      doc.providerReferenceKey !==
        stripeIdentityKey(
          "reference",
          identity.data.account,
          identity.data.environment,
          identity.data.reference,
        )) ||
    (doc.providerSessionKey &&
      (!identity.data.session ||
        doc.providerSessionKey !==
          stripeIdentityKey(
            "session",
            identity.data.account,
            identity.data.environment,
            identity.data.session,
          )))
  ) {
    throw new CmsError("The checkout payment identity is inconsistent.", "CONFLICT");
  }
}

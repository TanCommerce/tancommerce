import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { StripeCheckoutNotice } from "../stripe-webhook.ts";

type StoredDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];
const identitySchema = z.strictObject({
  provider: z.literal("stripe"),
  account: z.string().min(1),
  environment: z.enum(["test", "live"]),
  deliveryId: z.string().min(1),
});
const legacySchema = z.object({
  stripeAccountId: z.string().min(1),
  stripeEventId: z.string().min(1),
  livemode: z.boolean(),
});
const emptyIdentity = z.strictObject({});

const digest = (parts: Array<string | boolean>) =>
  `stripe-event-${createHash("sha256").update(JSON.stringify(parts)).digest("hex")}`;

export function stripeEventIds(account: string, eventId: string, livemode: boolean) {
  return {
    legacy: digest([account, eventId]),
    scoped: digest(["stripe", account, livemode, eventId]),
  };
}

export function assertStripeEventIdentity(doc: StoredDocument, id: string) {
  const legacy = legacySchema.safeParse(doc);
  if (!legacy.success) {
    throw new CmsError("The stored Stripe event identity is inconsistent.", "CONFLICT");
  }
  const expected = stripeEventIds(
    legacy.data.stripeAccountId,
    legacy.data.stripeEventId,
    legacy.data.livemode,
  );
  if (id !== expected.legacy && id !== expected.scoped) {
    throw new CmsError("The stored Stripe event does not match its durable ID.", "CONFLICT");
  }
  if (
    doc.providerEventIdentity === null ||
    doc.providerEventIdentity === undefined ||
    emptyIdentity.safeParse(doc.providerEventIdentity).success
  ) {
    return;
  }
  const identity = identitySchema.safeParse(doc.providerEventIdentity);
  if (
    !identity.success ||
    !legacy.success ||
    identity.data.account !== legacy.data.stripeAccountId ||
    identity.data.deliveryId !== legacy.data.stripeEventId ||
    identity.data.environment !== (legacy.data.livemode ? "live" : "test")
  ) {
    throw new CmsError("The stored Stripe event identity is inconsistent.", "CONFLICT");
  }
}

const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const optionalNumber = (value: unknown) => (typeof value === "number" ? value : undefined);

/** Recheck the exact event used for external verification under the settlement lock. */
export function assertStripeEventMatches(doc: StoredDocument, notice: StripeCheckoutNotice) {
  if (
    doc.stripeAccountId !== notice.stripeAccountId ||
    doc.stripeEventId !== notice.stripeEventId ||
    doc.checkoutAttemptId !== notice.checkoutAttemptId ||
    doc.stripeSessionId !== notice.stripeSessionId ||
    doc.livemode !== notice.livemode ||
    doc.outcome !== notice.outcome ||
    optionalText(doc.stripePaymentIntentId) !== optionalText(notice.stripePaymentIntentId) ||
    optionalText(doc.stripePaidEventAt) !== optionalText(notice.stripePaidEventAt) ||
    optionalNumber(doc.amount) !== optionalNumber(notice.amount) ||
    optionalText(doc.currency) !== optionalText(notice.currency)
  ) {
    throw new CmsError("The stored Stripe event changed during verification.", "CONFLICT");
  }
}

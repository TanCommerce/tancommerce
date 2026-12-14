import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";
import { providerEventCollection } from "./collections/index.ts";
import {
  paystackDisputeEvidenceSchema,
  paystackDisputeTypes,
} from "./paystack-dispute-evidence.ts";
import { paystackSplitEvidenceSchema } from "./paystack-split-evidence.ts";
import { validatePaymentProviderScope } from "./payment-provider/registry.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";

const context = systemContext("recover verified provider events");
const eventIdSchema = z.string().regex(/^provider-event-[a-f0-9]{64}$/);
const text = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const workSchema = z.strictObject({
  attempts: z.int().nonnegative().max(1_000_000).default(0),
  leaseHash: z.hash("sha256").optional(),
  leaseUntil: z.int().positive().optional(),
  nextAttemptAt: z.int().nonnegative().optional(),
});
const effectCheckpointsSchema = z.strictObject({
  paymentSettlement: z
    .strictObject({
      state: z.literal("completed"),
      targetId: text,
      auditId: z.string().regex(/^audit-[a-f0-9]{64}$/),
      at: z.int().positive(),
    })
    .optional(),
});
const eventSchema = z.object({
  provider: text,
  marketplace: z.string().min(1),
  account: z.string().min(1),
  environment: z.enum(["test", "live"]),
  deliveryId: text,
  eventType: text,
  reference: z.string().max(256).optional(),
  bodyDigest: z.hash("sha256"),
  paystackDisputeEvidence: z.union([paystackDisputeEvidenceSchema, z.strictObject({})]).nullish(),
  paystackSplitEvidence: z.union([paystackSplitEvidenceSchema, z.strictObject({})]).nullish(),
  processingState: z.enum(["recorded", "processing", "processed", "needs_review"]),
  work: workSchema.default({ attempts: 0 }),
  effectCheckpoints: effectCheckpointsSchema.default({}),
  _revision: z.int().positive(),
});
type Identity = { eventId: string; scope: PaymentProviderScope; providerId: string };
export type ProviderEventClaim = Identity & {
  token: string;
  deliveryId: string;
  eventType: string;
  reference: string;
  bodyDigest: string;
  paystackDisputeEvidence?: z.infer<typeof paystackDisputeEvidenceSchema>;
  paystackSplitEvidence?: z.infer<typeof paystackSplitEvidenceSchema>;
};
type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function parseEvent(value: unknown, eventId: string) {
  const parsed = eventSchema.safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Provider recovery state is invalid.", "CONFLICT");
  }
  const event = parsed.data;
  const expected = `provider-event-${digest(JSON.stringify([event.provider, event.marketplace, event.account, event.environment, event.deliveryId]))}`;
  const hasLease = event.work.leaseHash !== undefined && event.work.leaseUntil !== undefined;
  const split = paystackSplitEvidenceSchema.safeParse(event.paystackSplitEvidence);
  const dispute = paystackDisputeEvidenceSchema.safeParse(event.paystackDisputeEvidence);
  if (
    expected !== eventId ||
    (event.processingState === "processing") !== hasLease ||
    (event.work.leaseHash === undefined) !== (event.work.leaseUntil === undefined) ||
    (dispute.success &&
      (event.provider !== "paystack" ||
        !paystackDisputeTypes.some((type) => type === event.eventType) ||
        event.reference !== dispute.data.reference)) ||
    (split.success &&
      (event.provider !== "paystack" ||
        event.eventType !== "charge.success" ||
        event.reference !== split.data.reference ||
        event.account !== split.data.integration ||
        (split.data.environment && event.environment !== split.data.environment)))
  ) {
    throw new CmsError("Provider recovery state is invalid.", "CONFLICT");
  }
  return {
    ...event,
    paystackSplitEvidence: split.success ? split.data : undefined,
    paystackDisputeEvidence: dispute.success ? dispute.data : undefined,
  };
}

function matches(event: ReturnType<typeof parseEvent>, input: Identity) {
  const scope = validatePaymentProviderScope(input.scope);
  return (
    event.provider === input.providerId &&
    event.marketplace === scope.marketplace &&
    event.account === scope.account &&
    event.environment === scope.environment
  );
}

/** Recheck the claim in the transaction that commits local payment effects. */
export async function checkProviderEventClaim(
  tx: Transaction,
  claim: ProviderEventClaim,
): Promise<boolean> {
  const token = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(claim.token);
  const row = await tx.getDocument(
    providerEventCollection.name,
    eventIdSchema.parse(claim.eventId),
  );
  if (!row || row.deletedAt) {
    return false;
  }
  const event = parseEvent(row.doc, claim.eventId);
  return (
    matches(event, claim) &&
    event.processingState === "processing" &&
    event.deliveryId === claim.deliveryId &&
    event.eventType === claim.eventType &&
    event.reference === claim.reference &&
    event.bodyDigest === claim.bodyDigest &&
    JSON.stringify(event.paystackDisputeEvidence ?? null) ===
      JSON.stringify(claim.paystackDisputeEvidence ?? null) &&
    JSON.stringify(event.paystackSplitEvidence ?? null) ===
      JSON.stringify(claim.paystackSplitEvidence ?? null) &&
    Boolean(
      event.work.leaseUntil &&
      event.work.leaseUntil > Date.now() &&
      event.work.leaseHash &&
      timingSafeEqual(Buffer.from(event.work.leaseHash, "hex"), Buffer.from(digest(token), "hex")),
    )
  );
}

/** Atomically record the marketplace audit and local settlement checkpoint with payment effects. */
export async function checkpointProviderPaymentSettlement(
  tx: Transaction,
  claim: ProviderEventClaim,
  checkoutId: string,
): Promise<boolean> {
  if (!(await checkProviderEventClaim(tx, claim))) {
    return false;
  }
  const row = await tx.getDocument(
    providerEventCollection.name,
    eventIdSchema.parse(claim.eventId),
  );
  if (!row || row.deletedAt) {
    return false;
  }
  const event = parseEvent(row.doc, claim.eventId);
  const previous = event.effectCheckpoints.paymentSettlement;
  if (previous) {
    if (previous.targetId !== checkoutId) {
      throw new CmsError("Provider event settlement target changed.", "CONFLICT");
    }
    return true;
  }
  const at = Date.now();
  const audit = await appendMarketplaceAudit(
    tx,
    {
      marketplaceId: claim.scope.marketplace,
      actor: "tancommerce-provider-settlement",
      action: "marketplace.payment.settled",
      outcome: "success",
      targetType: "order",
      targetId: checkoutId,
      at,
    },
    `provider-event:${claim.eventId}:payment-settled`,
  );
  await commitDocument(
    providerEventCollection.name,
    claim.eventId,
    {
      ...row.doc,
      effectCheckpoints: {
        ...event.effectCheckpoints,
        paymentSettlement: {
          state: "completed",
          targetId: checkoutId,
          auditId: audit.id,
          at,
        },
      },
    },
    {
      ctx: context,
      actor: "tancommerce-event-worker",
      expectedRevision: event._revision,
      expectedPendingVersion: 0,
    },
  );
  return true;
}

/** Enumerate durable work in one configured provider account for a recovery scheduler. */
export async function listProviderEventWork(input: {
  scope: PaymentProviderScope;
  providerId: string;
  cursor?: string;
  limit?: number;
}) {
  const scope = validatePaymentProviderScope(input.scope);
  const providerId = text.parse(input.providerId);
  const cursor = input.cursor === undefined ? undefined : eventIdSchema.parse(input.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(input.limit ?? 25);
  const storage = await getCheckoutStorage();
  const where = [
    { field: "provider", value: providerId, scalar: true },
    { field: "marketplace", value: scope.marketplace, scalar: true },
    { field: "account", value: scope.account, scalar: true },
    { field: "environment", value: scope.environment, scalar: true },
    {
      or: [
        { field: "processingState", value: "recorded", scalar: true },
        { field: "processingState", value: "processing", scalar: true },
        { field: "processingState", value: "needs_review", scalar: true },
      ],
    },
    ...(cursor ? [{ field: "id", op: "gt" as const, value: cursor }] : []),
  ];
  const page = await storage.queryDocuments({
    collections: [providerEventCollection.name],
    where,
    sort: { field: "id", dir: "asc" },
    limit: limit + 1,
  });
  const rows = page.items.slice(0, limit);
  const items = rows.map((row) => {
    const event = parseEvent(row.doc, row.id);
    if (!matches(event, { eventId: row.id, scope, providerId })) {
      throw new CmsError("Provider recovery scope is invalid.", "CONFLICT");
    }
    return {
      eventId: row.id,
      status: event.processingState,
      nextAttemptAt: event.work.nextAttemptAt ?? null,
    };
  });
  return { items, nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null };
}

/** Internal worker boundary; no provider call or payment effect occurs inside the lock. */
export async function claimProviderEvent(input: Identity & { leaseMs?: number }) {
  const identity = {
    eventId: eventIdSchema.parse(input.eventId),
    providerId: text.parse(input.providerId),
    scope: validatePaymentProviderScope(input.scope),
  };
  const leaseMs = z
    .int()
    .min(1000)
    .max(300_000)
    .parse(input.leaseMs ?? 30_000);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const row = await tx.getDocument(providerEventCollection.name, identity.eventId);
    if (!row || row.deletedAt) {
      return { status: "not_found" as const };
    }
    const event = parseEvent(row.doc, identity.eventId);
    if (!matches(event, identity)) {
      return { status: "not_found" as const };
    }
    if (event.processingState === "processed" || event.processingState === "needs_review") {
      return { status: event.processingState };
    }
    const now = Date.now();
    if (event.processingState === "processing" && (event.work.leaseUntil ?? 0) > now) {
      return { status: "busy" as const };
    }
    if (event.processingState === "recorded" && (event.work.nextAttemptAt ?? 0) > now) {
      return { status: "deferred" as const };
    }
    if (event.work.attempts >= 1_000_000) {
      throw new CmsError("Provider recovery requires review.", "CONFLICT");
    }
    const token = randomBytes(32).toString("hex");
    const work = {
      attempts: event.work.attempts + 1,
      leaseHash: digest(token),
      leaseUntil: now + leaseMs,
    };
    await commitDocument(
      providerEventCollection.name,
      identity.eventId,
      { ...row.doc, processingState: "processing", work },
      {
        ctx: context,
        actor: "tancommerce-event-worker",
        expectedRevision: event._revision,
        expectedPendingVersion: 0,
      },
    );
    return {
      status: "claimed" as const,
      token,
      event: {
        provider: event.provider,
        marketplace: event.marketplace,
        account: event.account,
        environment: event.environment,
        deliveryId: event.deliveryId,
        eventType: event.eventType,
        reference: event.reference || undefined,
        bodyDigest: event.bodyDigest,
        paystackSplitEvidence: event.paystackSplitEvidence,
        paystackDisputeEvidence: event.paystackDisputeEvidence,
        attempts: work.attempts,
      },
    };
  });
}

/** Only mark processed after the provider has been reverified and all local effects are durable. */
export async function finishProviderEvent(
  input: Identity & {
    token: string;
    outcome: "processed" | "retry" | "needs_review";
    retryAfterMs?: number;
  },
) {
  const identity = {
    eventId: eventIdSchema.parse(input.eventId),
    providerId: text.parse(input.providerId),
    scope: validatePaymentProviderScope(input.scope),
  };
  const token = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(input.token);
  const outcome = z.enum(["processed", "retry", "needs_review"]).parse(input.outcome);
  const retryAfterMs = z
    .int()
    .min(0)
    .max(86_400_000)
    .parse(input.retryAfterMs ?? 0);
  if (outcome !== "retry" && input.retryAfterMs !== undefined) {
    throw new Error("Retry delay is only valid for retry");
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const row = await tx.getDocument(providerEventCollection.name, identity.eventId);
    if (!row || row.deletedAt) {
      return false;
    }
    const event = parseEvent(row.doc, identity.eventId);
    if (
      !matches(event, identity) ||
      event.processingState !== "processing" ||
      !event.work.leaseHash ||
      !event.work.leaseUntil ||
      event.work.leaseUntil <= Date.now() ||
      !timingSafeEqual(Buffer.from(event.work.leaseHash, "hex"), Buffer.from(digest(token), "hex"))
    ) {
      return false;
    }
    const work =
      outcome === "retry"
        ? { attempts: event.work.attempts, nextAttemptAt: Date.now() + retryAfterMs }
        : { attempts: event.work.attempts };
    await commitDocument(
      providerEventCollection.name,
      identity.eventId,
      { ...row.doc, processingState: outcome === "retry" ? "recorded" : outcome, work },
      {
        ctx: context,
        actor: "tancommerce-event-worker",
        expectedRevision: event._revision,
        expectedPendingVersion: 0,
      },
    );
    return true;
  });
}

import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type {
  DocumentIndex,
  IndexedDocumentRecord,
  StorageOps,
  StorageQuery,
} from "@tanstack/cms-core/storage";
import { z } from "zod";
import { marketplaceAuditCollection, marketplaceAuditHoldCollection } from "./collections/index.ts";
import type { MarketplaceAuditConfig } from "./types.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const auditActions = [
  "marketplace.policy.updated",
  "marketplace.seller.updated",
  "marketplace.note.created",
  "marketplace.note.edited",
  "marketplace.note.deleted",
  "marketplace.note.solved",
  "marketplace.seller.onboarding_started",
  "marketplace.seller.account_associated",
  "marketplace.seller.capability_updated",
  "marketplace.fulfillment.recorded",
  "marketplace.fulfillment.revoked",
  "marketplace.refund.reserved",
  "marketplace.refund.dispatched",
  "marketplace.refund.reconciled",
  "marketplace.transfer.claimed",
  "marketplace.transfer.dispatched",
  "marketplace.transfer.reconciled",
  "marketplace.dispute.observed",
  "marketplace.payment.recovered",
  "marketplace.payment.settled",
  "audit.read",
  "audit.hold.set",
  "audit.hold.released",
  "audit.retention.purged",
] as const;
const auditEventSchema = z
  .strictObject({
    marketplaceId: id,
    actor: id,
    action: z.enum(auditActions),
    outcome: z.enum(["success", "conflict", "failed", "rejected", "unknown"]),
    targetType: z.enum([
      "marketplace",
      "seller",
      "account_association",
      "checkout",
      "order",
      "refund",
      "transfer",
      "dispute",
      "provider_event",
      "audit_record",
      "marketplace_note",
    ]),
    targetId: id,
    sellerId: id.optional(),
    at: z.int().nonnegative(),
    purgedCount: z.int().nonnegative().optional(),
    reasonCode: z.enum(["chargeback", "regulatory_review", "litigation", "other"]).optional(),
  })
  .refine(
    (event) =>
      (event.action === "audit.retention.purged") === (event.purgedCount !== undefined) &&
      ["audit.hold.set", "audit.hold.released"].includes(event.action) ===
        (event.reasonCode !== undefined),
    { message: "Purge and legal-hold events require only their approved metadata." },
  );
const holdSchema = z.object({
  marketplaceId: id,
  targetAuditId: z.string().regex(/^audit-[a-f0-9]{64}$/),
  active: z.boolean(),
  changedAt: z.int().nonnegative(),
  revision: z.int().positive(),
});
const PAGE_SIZE = 1000;
const MAX_RETENTION_SCAN = 100_000;
const MAX_RETENTION_BATCH = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type MarketplaceAuditEvent = z.infer<typeof auditEventSchema>;
type MarketplaceAuditHold = {
  marketplaceId: string;
  targetAuditId: string;
  active: boolean;
  changedAt: number;
  revision: number;
};
type MarketplaceAuditRecordValues =
  | {
      marketplaceId: string;
      action: MarketplaceAuditEvent["action"];
      at: number;
      event: MarketplaceAuditEvent;
    }
  | MarketplaceAuditHold;

type MarketplaceAuditStoredDocument = Pick<IndexedDocumentRecord, "id" | "doc" | "deletedAt">;
type MarketplaceAuditQuery = Pick<
  StorageQuery,
  "collections" | "where" | "sort" | "limit" | "offset"
>;
type MarketplaceAuditQueryResult = {
  total: number;
  items: Array<MarketplaceAuditStoredDocument>;
};

export type MarketplaceAuditTransaction = {
  lockCollection?: StorageOps["lockCollection"];
  getDocument: (collection: string, id: string) => Promise<MarketplaceAuditStoredDocument | null>;
  putDocument: StorageOps["putDocument"];
  deleteDocument: StorageOps["deleteDocument"];
  queryDocuments: (query: MarketplaceAuditQuery) => Promise<MarketplaceAuditQueryResult>;
};

function hashId(prefix: string, value: unknown) {
  return `${prefix}-${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

function recordIndex(title: string): DocumentIndex {
  return {
    published: false,
    locale: "en",
    slug: null,
    title,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
  };
}

async function putSystemRecord(
  tx: MarketplaceAuditTransaction,
  collection: string,
  recordId: string,
  values: MarketplaceAuditRecordValues,
  title: string,
  at: number,
) {
  const timestamp = new Date(at).toISOString();
  const existing = await tx.getDocument(collection, recordId);
  if (existing?.deletedAt) {
    throw new CmsError("Marketplace audit system record is unavailable.", "CONFLICT");
  }
  const revision = existing ? z.int().positive().parse(existing.doc._revision) + 1 : 1;
  await tx.putDocument(
    {
      collection,
      id: recordId,
      updatedAt: timestamp,
      doc: {
        ...values,
        published: false,
        createdAt: existing?.doc.createdAt ?? timestamp,
        updatedAt: timestamp,
        _revision: revision,
      },
    },
    recordIndex(title),
  );
}

async function lockAudit(tx: MarketplaceAuditTransaction, includeHolds = false) {
  if (!tx.lockCollection) {
    throw new CmsError(
      "Marketplace audit requires transactional collection locks.",
      "NOT_CONFIGURED",
    );
  }
  await tx.lockCollection(marketplaceAuditCollection.name);
  if (includeHolds) {
    await tx.lockCollection(marketplaceAuditHoldCollection.name);
  }
}

/** Insert one redacted event under a caller-stable key. Existing IDs are immutable. */
export async function appendMarketplaceAudit(
  tx: MarketplaceAuditTransaction,
  eventInput: MarketplaceAuditEvent,
  eventKey: string,
) {
  const event = auditEventSchema.parse(eventInput);
  if (!eventKey || eventKey.length > 512) {
    throw new CmsError("Marketplace audit event key is invalid.", "VALIDATION_FAILED");
  }
  await lockAudit(tx);
  const recordId = hashId("audit", [event.marketplaceId, eventKey]);
  const existing = await tx.getDocument(marketplaceAuditCollection.name, recordId);
  if (existing) {
    const stored = auditEventSchema.safeParse(existing.doc.event);
    const priorEvent = stored.success ? { ...stored.data, at: 0 } : null;
    const nextEvent = { ...event, at: 0 };
    if (!priorEvent || JSON.stringify(priorEvent) !== JSON.stringify(nextEvent)) {
      throw new CmsError("Marketplace audit event key was reused.", "CONFLICT");
    }
    return { id: recordId, inserted: false as const };
  }
  await putSystemRecord(
    tx,
    marketplaceAuditCollection.name,
    recordId,
    { marketplaceId: event.marketplaceId, action: event.action, at: event.at, event },
    event.action,
    event.at,
  );
  return { id: recordId, inserted: true as const };
}

async function pageMarketplaceRecords(
  tx: MarketplaceAuditTransaction,
  collection: string,
  marketplaceId: string,
) {
  const records: MarketplaceAuditQueryResult["items"] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await tx.queryDocuments({
      collections: [collection],
      where: [{ field: "marketplaceId", op: "eq", value: marketplaceId, scalar: true }],
      sort: { field: "id", dir: "asc" },
      limit: PAGE_SIZE,
      offset,
    });
    records.push(...page.items);
    if (page.items.length < PAGE_SIZE) {
      return records;
    }
    if (records.length >= MAX_RETENTION_SCAN) {
      throw new CmsError("Marketplace audit retention scan exceeds its safe bound.", "CONFLICT");
    }
  }
}

/** Purge expired audit records in a bounded batch; active legal holds always win. */
export async function purgeExpiredMarketplaceAudit(input: {
  transaction: MarketplaceAuditTransaction;
  marketplaceId: string;
  actor: string;
  retentionDays?: number;
  now?: number;
  batchSize?: number;
  eventKey?: string;
}) {
  const retentionDays = z
    .int()
    .min(1)
    .max(36_500)
    .parse(input.retentionDays ?? 365);
  const now = z
    .int()
    .nonnegative()
    .parse(input.now ?? Date.now());
  const batchSize = z
    .int()
    .min(1)
    .max(MAX_RETENTION_BATCH)
    .parse(input.batchSize ?? MAX_RETENTION_BATCH);
  await lockAudit(input.transaction, true);
  const eventKey = input.eventKey ?? `retention:${now}`;
  const operationId = hashId("audit", [input.marketplaceId, eventKey]);
  const previousOperation = await input.transaction.getDocument(
    marketplaceAuditCollection.name,
    operationId,
  );
  if (previousOperation) {
    const previousEvent = auditEventSchema.safeParse(previousOperation.doc.event);
    if (!previousEvent.success || previousEvent.data.action !== "audit.retention.purged") {
      throw new CmsError("Marketplace retention request ID was reused.", "CONFLICT");
    }
    return {
      purgedCount: previousEvent.data.purgedCount!,
      cutoff: previousEvent.data.at - retentionDays * DAY_MS,
    };
  }
  const records = await pageMarketplaceRecords(
    input.transaction,
    marketplaceAuditCollection.name,
    input.marketplaceId,
  );
  const holds = await pageMarketplaceRecords(
    input.transaction,
    marketplaceAuditHoldCollection.name,
    input.marketplaceId,
  );
  const activeHolds = new Set<string>();
  for (const row of holds) {
    const hold = holdSchema.safeParse(row.doc);
    if (!hold.success || hold.data.marketplaceId !== input.marketplaceId) {
      throw new CmsError("Marketplace audit hold state is unavailable.", "INTERNAL");
    }
    if (hold.data.active) {
      activeHolds.add(hold.data.targetAuditId);
    }
  }
  const cutoff = now - retentionDays * DAY_MS;
  const expired: Array<{ id: string; at: number }> = [];
  for (const row of records) {
    const event = auditEventSchema.safeParse(row.doc.event);
    if (!event.success || event.data.marketplaceId !== input.marketplaceId) {
      throw new CmsError("Marketplace audit state is unavailable.", "INTERNAL");
    }
    if (event.data.at <= cutoff && !activeHolds.has(row.id)) {
      expired.push({ id: row.id, at: event.data.at });
    }
  }
  expired.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const selected = expired.slice(0, batchSize);
  for (const row of selected) {
    await input.transaction.deleteDocument(marketplaceAuditCollection.name, row.id);
    const holdId = hashId("hold", [input.marketplaceId, row.id]);
    const hold = await input.transaction.getDocument(marketplaceAuditHoldCollection.name, holdId);
    if (hold && hold.doc.active !== true) {
      await input.transaction.deleteDocument(marketplaceAuditHoldCollection.name, holdId);
    }
  }
  const event = {
    marketplaceId: input.marketplaceId,
    actor: input.actor,
    action: "audit.retention.purged" as const,
    outcome: "success" as const,
    targetType: "marketplace" as const,
    targetId: input.marketplaceId,
    at: now,
    purgedCount: selected.length,
  };
  await appendMarketplaceAudit(input.transaction, event, eventKey);
  return { purgedCount: selected.length, cutoff };
}

/** Trusted host scheduler entry point; callers must schedule it at their chosen cadence. */
export async function runMarketplaceAuditRetention(input: {
  marketplaceId: string;
  retentionDays?: number;
  now?: number;
  batchSize?: number;
}) {
  const { getCheckoutStorage } = await import("./checkout-store.ts");
  const storage = await getCheckoutStorage();
  const now = input.now ?? Date.now();
  return storage.transaction((transaction) =>
    purgeExpiredMarketplaceAudit({
      ...input,
      transaction,
      actor: "tancommerce-audit-retention-worker",
      eventKey: `scheduled-retention:${now}`,
    }),
  );
}

function staff(ctx: CmsOpContext) {
  const { request, session } = ctx;
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes("marketplace_audit"))
  ) {
    throw new CmsError("Marketplace audit access is required.", "FORBIDDEN");
  }
  return { request, session };
}

/** Staff operations are opt-in and require the host grant on every request. */
export function marketplaceAuditOps(config: MarketplaceAuditConfig) {
  const retentionDays = z
    .int()
    .min(1)
    .max(36_500)
    .parse(config.retentionDays ?? 365);
  if (!id.safeParse(config.marketplaceId).success || typeof config.authorize !== "function") {
    throw new Error("Marketplace audit requires a marketplace ID and authorization callback.");
  }
  const requestId = z.uuid();
  const listInput = z.strictObject({
    requestId,
    limit: z.int().min(1).max(100),
    offset: z.int().nonnegative().max(100_000),
  });
  const holdInput = z.strictObject({
    requestId,
    targetAuditId: z.string().regex(/^audit-[a-f0-9]{64}$/),
    reasonCode: z.enum(["chargeback", "regulatory_review", "litigation", "other"]),
  });

  async function authorize(
    ctx: CmsOpContext,
    tx: StorageOps,
    action: "read" | "set_hold" | "release_hold" | "purge",
  ) {
    const { request, session } = staff(ctx);
    let allowed: boolean;
    try {
      allowed = await config.authorize({ session, request, transaction: tx, action });
    } catch {
      throw new CmsError("Marketplace audit authorization is unavailable.", "INTERNAL");
    }
    if (allowed !== true) {
      throw new CmsError("Marketplace audit access is required.", "FORBIDDEN");
    }
    return { request, session };
  }

  return [
    defineOp({
      name: "tancommerceListMarketplaceAudit",
      method: "GET",
      access: "public",
      description: "Read redacted audit events for the authorized marketplace.",
      input: listInput,
      async run(input, ctx) {
        const data = listInput.parse(input);
        staff(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const { session } = await authorize(ctx, tx, "read");
          const now = Date.now();
          await appendMarketplaceAudit(
            tx,
            {
              marketplaceId: config.marketplaceId,
              actor: session.user!.id,
              action: "audit.read",
              outcome: "success",
              targetType: "marketplace",
              targetId: config.marketplaceId,
              at: now,
            },
            `read:${data.requestId}`,
          );
          const result = await tx.queryDocuments({
            collections: [marketplaceAuditCollection.name],
            where: [
              { field: "marketplaceId", op: "eq", value: config.marketplaceId, scalar: true },
            ],
            sort: { field: "at", dir: "desc" },
            limit: data.limit,
            offset: data.offset,
          });
          const events = result.items.map((row) => ({
            id: row.id,
            event: auditEventSchema.parse(row.doc.event),
          }));
          return { events, total: result.total };
        });
      },
    }),
    defineOp({
      name: "tancommerceSetMarketplaceAuditHold",
      method: "POST",
      access: "public",
      description: "Place a host-authorized legal hold on an audit record.",
      input: holdInput,
      async run(input, ctx) {
        const data = holdInput.parse(input);
        staff(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const { session } = await authorize(ctx, tx, "set_hold");
          await lockAudit(tx, true);
          const target = await tx.getDocument(marketplaceAuditCollection.name, data.targetAuditId);
          const targetEvent = auditEventSchema.safeParse(target?.doc.event);
          if (!targetEvent.success || targetEvent.data.marketplaceId !== config.marketplaceId) {
            throw new CmsError("Marketplace audit record was not found.", "NOT_FOUND");
          }
          const now = Date.now();
          const holdId = hashId("hold", [config.marketplaceId, data.targetAuditId]);
          const current = await tx.getDocument(marketplaceAuditHoldCollection.name, holdId);
          const hold = current ? holdSchema.parse(current.doc) : null;
          const event = {
            marketplaceId: config.marketplaceId,
            actor: session.user!.id,
            action: "audit.hold.set" as const,
            outcome: "success" as const,
            targetType: "audit_record" as const,
            targetId: data.targetAuditId,
            at: now,
            reasonCode: data.reasonCode,
          };
          const appended = await appendMarketplaceAudit(tx, event, `hold:set:${data.requestId}`);
          if (appended.inserted) {
            await putSystemRecord(
              tx,
              marketplaceAuditHoldCollection.name,
              holdId,
              {
                marketplaceId: config.marketplaceId,
                targetAuditId: data.targetAuditId,
                active: true,
                changedAt: now,
                revision: (hold?.revision ?? 0) + 1,
              },
              data.targetAuditId,
              now,
            );
          }
          return { status: "held" as const, targetAuditId: data.targetAuditId };
        });
      },
    }),
    defineOp({
      name: "tancommerceReleaseMarketplaceAuditHold",
      method: "POST",
      access: "public",
      description: "Release a host-authorized legal hold on an audit record.",
      input: holdInput,
      async run(input, ctx) {
        const data = holdInput.parse(input);
        staff(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const { session } = await authorize(ctx, tx, "release_hold");
          await lockAudit(tx, true);
          const holdId = hashId("hold", [config.marketplaceId, data.targetAuditId]);
          const current = await tx.getDocument(marketplaceAuditHoldCollection.name, holdId);
          const hold = holdSchema.safeParse(current?.doc);
          if (!current || !hold.success || hold.data.marketplaceId !== config.marketplaceId) {
            throw new CmsError("Active marketplace audit hold was not found.", "NOT_FOUND");
          }
          const now = Date.now();
          const event = {
            marketplaceId: config.marketplaceId,
            actor: session.user!.id,
            action: "audit.hold.released" as const,
            outcome: "success" as const,
            targetType: "audit_record" as const,
            targetId: data.targetAuditId,
            at: now,
            reasonCode: data.reasonCode,
          };
          const appended = await appendMarketplaceAudit(
            tx,
            event,
            `hold:release:${data.requestId}`,
          );
          if (appended.inserted) {
            if (!hold.data.active) {
              throw new CmsError("Active marketplace audit hold was not found.", "NOT_FOUND");
            }
            await putSystemRecord(
              tx,
              marketplaceAuditHoldCollection.name,
              holdId,
              {
                ...hold.data,
                active: false,
                changedAt: now,
                revision: hold.data.revision + 1,
              },
              data.targetAuditId,
              now,
            );
          }
          return { status: "released" as const, targetAuditId: data.targetAuditId };
        });
      },
    }),
    defineOp({
      name: "tancommercePurgeMarketplaceAudit",
      method: "POST",
      access: "public",
      description: "Purge expired marketplace audit records while honoring active legal holds.",
      input: z.strictObject({ requestId }),
      async run(input, ctx) {
        const data = z.strictObject({ requestId }).parse(input);
        staff(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const { session } = await authorize(ctx, tx, "purge");
          return purgeExpiredMarketplaceAudit({
            transaction: tx,
            marketplaceId: config.marketplaceId,
            actor: session.user!.id,
            retentionDays,
            eventKey: `staff-retention:${data.requestId}`,
          });
        });
      },
    }),
  ] as const;
}

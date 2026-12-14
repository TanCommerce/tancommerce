import { createHash } from "node:crypto";
import { publicContext } from "@tanstack/cms-core/server";
import type { Doc } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { expect, it, vi } from "vite-plus/test";
import {
  appendMarketplaceAudit,
  marketplaceAuditOps,
  purgeExpiredMarketplaceAudit,
} from "../src/marketplace-audit.ts";
import type {
  MarketplaceAuditEvent,
  MarketplaceAuditTransaction,
} from "../src/marketplace-audit.ts";
import {
  marketplaceAuditCollection,
  marketplaceAuditHoldCollection,
} from "../src/collections/index.ts";
import type { MarketplaceAuditConfig } from "../src/types.ts";

function memoryStorage() {
  const docs = new Map<string, IndexedDocumentRecord>();
  const locks: Array<string> = [];
  const tx = {
    async lockCollection(collection: string) {
      locks.push(collection);
    },
    async getDocument(collection: string, id: string) {
      const row = docs.get(`${collection}:${id}`);
      return row ? { ...row } : null;
    },
    async putDocument(
      record: {
        collection: string;
        id: string;
        doc: Doc;
        updatedAt: string;
      },
      index: Omit<IndexedDocumentRecord, "collection" | "id" | "doc" | "updatedAt">,
    ) {
      docs.set(`${record.collection}:${record.id}`, { ...record, ...index });
    },
    async deleteDocument(collection: string, id: string) {
      docs.delete(`${collection}:${id}`);
    },
    async queryDocuments(query: Parameters<MarketplaceAuditTransaction["queryDocuments"]>[0]) {
      const marketplaceId = query.where
        ?.flatMap((clause) =>
          "field" in clause && clause.field === "marketplaceId" ? [clause.value] : [],
        )
        .at(0);
      const rows = [...docs.values()]
        .filter((row) => query.collections.includes(row.collection))
        .filter((row) => marketplaceId === undefined || row.doc.marketplaceId === marketplaceId)
        .sort((a, b) => {
          const field = query.sort?.field ?? "id";
          const left = field === "id" ? a.id : auditTimestamp(a.doc);
          const right = field === "id" ? b.id : auditTimestamp(b.doc);
          return (left < right ? -1 : left > right ? 1 : 0) * (query.sort?.dir === "desc" ? -1 : 1);
        });
      return {
        total: rows.length,
        items: rows.slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? rows.length)),
      };
    },
  } satisfies MarketplaceAuditTransaction;
  return { tx, docs, locks };
}

function auditTimestamp(doc: Doc): number {
  const event = doc.event;
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    return 0;
  }
  return typeof event.at === "number" ? event.at : 0;
}

function auditEvent(overrides: Partial<MarketplaceAuditEvent> = {}): MarketplaceAuditEvent {
  return {
    marketplaceId: "market-a",
    actor: "staff-a",
    action: "marketplace.policy.updated",
    outcome: "success",
    targetType: "marketplace",
    targetId: "market-a",
    at: 1000,
    ...overrides,
  };
}

it("stores redacted append-only events and treats a stable key as idempotent", async () => {
  const { tx, docs } = memoryStorage();
  const first = await appendMarketplaceAudit(tx, auditEvent(), "policy:1");
  const retry = await appendMarketplaceAudit(tx, auditEvent({ at: 2000 }), "policy:1");
  expect(first.inserted).toBe(true);
  expect(retry).toEqual({ id: first.id, inserted: false });
  expect(docs.size).toBe(1);
  const stored = docs.get(`${marketplaceAuditCollection.name}:${first.id}`)?.doc;
  expect(stored?.event).toMatchObject({ at: 1000 });
  expect(stored && auditTimestamp(stored)).toBe(1000);
  await expect(
    appendMarketplaceAudit(tx, auditEvent({ action: "marketplace.seller.updated" }), "policy:1"),
  ).rejects.toThrow("key was reused");
  await expect(
    appendMarketplaceAudit(
      tx,
      Object.assign(auditEvent(), { secretKey: "must-not-persist" }),
      "secret:1",
    ),
  ).rejects.toThrow();
});

it("uses the 365-day default and never purges an active legal hold", async () => {
  const { tx, docs, locks } = memoryStorage();
  const now = 400 * 24 * 60 * 60 * 1000;
  const expiredAt = now - 366 * 24 * 60 * 60 * 1000;
  const held = await appendMarketplaceAudit(
    tx,
    auditEvent({ at: expiredAt, targetId: "order-held", targetType: "order" }),
    "held-event",
  );
  const purgeable = await appendMarketplaceAudit(
    tx,
    auditEvent({ at: expiredAt, targetId: "order-old", targetType: "order" }),
    "old-event",
  );
  const holdId = `hold-${createHash("sha256")
    .update(JSON.stringify(["market-a", held.id]))
    .digest("hex")}`;
  await tx.putDocument(
    {
      collection: marketplaceAuditHoldCollection.name,
      id: holdId,
      updatedAt: new Date(now).toISOString(),
      doc: {
        marketplaceId: "market-a",
        targetAuditId: held.id,
        active: true,
        changedAt: now,
        revision: 1,
        published: false,
      },
    },
    {
      published: false,
      locale: "en",
      slug: null,
      title: held.id,
      publishAt: null,
      unpublishAt: null,
      deletedAt: null,
    },
  );

  const result = await purgeExpiredMarketplaceAudit({
    transaction: tx,
    marketplaceId: "market-a",
    actor: "worker",
    now,
  });
  expect(result.purgedCount).toBe(1);
  expect(docs.has(`${marketplaceAuditCollection.name}:${held.id}`)).toBe(true);
  expect(docs.has(`${marketplaceAuditCollection.name}:${purgeable.id}`)).toBe(false);
  expect(locks).toEqual(
    expect.arrayContaining([marketplaceAuditCollection.name, marketplaceAuditHoldCollection.name]),
  );
});

it("honors configured retention and replays a completed purge request idempotently", async () => {
  const { tx, docs } = memoryStorage();
  const now = 100 * 24 * 60 * 60 * 1000;
  const eventAt = now - 31 * 24 * 60 * 60 * 1000;
  const old = await appendMarketplaceAudit(
    tx,
    auditEvent({ at: eventAt }),
    "older-than-configured-retention",
  );
  const first = await purgeExpiredMarketplaceAudit({
    transaction: tx,
    marketplaceId: "market-a",
    actor: "staff-a",
    retentionDays: 30,
    now,
    eventKey: "staff-retention:request-one",
  });
  const retry = await purgeExpiredMarketplaceAudit({
    transaction: tx,
    marketplaceId: "market-a",
    actor: "staff-a",
    retentionDays: 30,
    now: now + 1000,
    eventKey: "staff-retention:request-one",
  });
  expect(first.purgedCount).toBe(1);
  expect(retry.purgedCount).toBe(1);
  expect(docs.has(`${marketplaceAuditCollection.name}:${old.id}`)).toBe(false);
  expect(
    [...docs.keys()].filter((key) => key.startsWith(`${marketplaceAuditCollection.name}:`)),
  ).toHaveLength(1);
});

it("fails closed when the storage adapter cannot lock audit collections", async () => {
  const { tx } = memoryStorage();
  const unlocked = { ...tx, lockCollection: undefined };
  await expect(appendMarketplaceAudit(unlocked, auditEvent(), "without-lock")).rejects.toThrow(
    "transactional collection locks",
  );
});

it("registers audit operations only when explicitly configured and rejects agent access", async () => {
  const config: MarketplaceAuditConfig = {
    marketplaceId: "market-a",
    authorize: vi.fn(async () => true),
  };
  const ops = marketplaceAuditOps(config);
  expect(ops.map((op) => op.name)).toEqual([
    "tancommerceListMarketplaceAudit",
    "tancommerceSetMarketplaceAuditHold",
    "tancommerceReleaseMarketplaceAuditHold",
    "tancommercePurgeMarketplaceAudit",
  ]);
  await expect(
    ops[0].run(
      { requestId: "00000000-0000-4000-8000-000000000000", limit: 10, offset: 0 },
      {
        actor: "api",
        request: new Request("https://store.example.test"),
        access: publicContext(),
        session: {
          isAuthenticated: true,
          isAdmin: true,
          role: "admin",
          user: { id: "agent" },
          permissions: [],
          agent: "agent",
        },
      },
    ),
  ).rejects.toThrow("access");
});

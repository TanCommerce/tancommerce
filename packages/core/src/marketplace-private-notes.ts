import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import {
  marketplaceAuditCollection,
  marketplacePrivateNoteCollection,
} from "./collections/index.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";
import { putTransactionalDocument } from "./transactional-document.ts";
import type { MarketplacePrivateNotesConfig } from "./types.ts";

const collection = marketplacePrivateNoteCollection.name;
const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const body = z.string().trim().min(1).max(4000);
const target = { targetType: z.enum(["seller", "product"]), targetId: identity };
const noteId = z.string().regex(/^note-[a-f0-9]{64}$/);
const storedNote = z
  .object({
    marketplaceId: identity,
    targetType: target.targetType,
    targetId: identity,
    kind: z.enum(["note", "flag"]),
    state: z.enum(["note", "open", "solved"]),
    body,
    source: z.literal("migrated").optional(),
    authorId: identity,
    authorName: z.string().min(1).max(256),
    at: z.int().nonnegative(),
    changedAt: z.int().nonnegative(),
    changedBy: identity,
    solvedBy: identity.optional(),
    solvedAt: z.int().nonnegative().optional(),
    resolution: z.string().max(4000).optional(),
  })
  .refine((note) =>
    note.kind === "note"
      ? note.state === "note" &&
        note.solvedAt === undefined &&
        note.solvedBy === undefined &&
        note.resolution === undefined
      : note.source !== undefined
        ? false
        : note.state === "open"
          ? note.solvedAt === undefined &&
            note.solvedBy === undefined &&
            note.resolution === undefined
          : note.state === "solved" && note.solvedAt !== undefined && note.solvedBy !== undefined,
  );
type Note = z.infer<typeof storedNote>;

function recordId(marketplaceId: string, requestId: string) {
  return (
    "note-" +
    createHash("sha256")
      .update(JSON.stringify([marketplaceId, requestId]))
      .digest("hex")
  );
}

async function authorize(
  config: MarketplacePrivateNotesConfig,
  ctx: CmsOpContext,
  tx: StorageOps,
  action: Parameters<MarketplacePrivateNotesConfig["authorize"]>[0]["action"],
  input: { targetType: "seller" | "product"; targetId: string },
) {
  const { request, session } = ctx;
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes(collection))
  ) {
    throw new CmsError("Private notes require authorized staff access.", "FORBIDDEN");
  }
  let allowed: boolean;
  try {
    allowed = await config.authorize({
      session,
      request,
      transaction: tx,
      action,
      targetType: input.targetType,
      targetId: input.targetId,
    });
  } catch {
    throw new CmsError("Private note authorization is unavailable.", "INTERNAL");
  }
  if (allowed !== true) {
    throw new CmsError("Private notes require authorized staff access.", "FORBIDDEN");
  }
  return { id: session.user.id, name: (session.user.name || session.user.id).slice(0, 256) };
}

async function lock(tx: StorageOps) {
  if (!tx.lockCollection) {
    throw new CmsError("Private notes require transactional locks.", "NOT_CONFIGURED");
  }
  await tx.lockCollection(collection);
}

function view(id: string, revision: number, note: Note) {
  return { id, revision, ...note };
}

async function readNote(
  tx: StorageOps,
  config: MarketplacePrivateNotesConfig,
  input: {
    id: string;
    targetType: "seller" | "product";
    targetId: string;
    expectedRevision: number;
  },
) {
  const row = await tx.getDocument(collection, input.id);
  const parsed = storedNote.safeParse(row?.doc.note);
  if (
    !row ||
    row.deletedAt ||
    !parsed.success ||
    parsed.data.marketplaceId !== config.marketplaceId ||
    parsed.data.targetType !== input.targetType ||
    parsed.data.targetId !== input.targetId
  ) {
    throw new CmsError("Private note not found.", "NOT_FOUND");
  }
  if (row.doc._revision !== input.expectedRevision) {
    throw new CmsError("Private note changed. Reload and try again.", "CONFLICT");
  }
  return { row, note: parsed.data };
}

async function audit(
  tx: StorageOps,
  config: MarketplacePrivateNotesConfig,
  note: Note,
  id: string,
  revision: number,
  actor: string,
  action: "created" | "edited" | "deleted" | "solved",
  at: number,
) {
  await appendMarketplaceAudit(
    tx,
    {
      marketplaceId: config.marketplaceId,
      actor,
      action: `marketplace.note.${action}`,
      outcome: "success",
      targetType: "marketplace_note",
      targetId: id,
      ...(note.targetType === "seller" ? { sellerId: note.targetId } : null),
      at,
    },
    `note:${id}:${revision}:${action}`,
  );
}

function document(note: Note) {
  return {
    marketplaceId: note.marketplaceId,
    targetType: note.targetType,
    targetId: note.targetId,
    state: note.state,
    at: note.at,
    note,
    published: false,
  };
}

const mutation = z.strictObject({ ...target, id: noteId, expectedRevision: z.int().positive() });

/** Private staff notes and red flags. No note content is written to the audit ledger. */
export function marketplacePrivateNoteOps(config: MarketplacePrivateNotesConfig) {
  identity.parse(config.marketplaceId);
  if (typeof config.authorize !== "function") {
    throw new Error("Private note authorization is required.");
  }
  return [
    defineOp({
      name: "tancommerceListMarketplacePrivateNotes",
      method: "GET",
      access: "public",
      description: "List private notes for an authorized vendor or product.",
      input: z.strictObject({
        ...target,
        limit: z.int().min(1).max(100).default(5),
        offset: z.int().nonnegative().default(0),
      }),
      async run(input, ctx) {
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          await authorize(config, ctx, tx, "read", input);
          await lock(tx);
          const where = [
            {
              field: "marketplaceId",
              op: "eq" as const,
              value: config.marketplaceId,
              scalar: true,
            },
            { field: "targetType", op: "eq" as const, value: input.targetType, scalar: true },
            { field: "targetId", op: "eq" as const, value: input.targetId, scalar: true },
          ];
          const page = await tx.queryDocuments({
            collections: [collection],
            where,
            sort: { field: "at", dir: "desc" },
            limit: input.limit,
            offset: input.offset,
          });
          const flags = await tx.queryDocuments({
            collections: [collection],
            where: [...where, { field: "state", op: "eq", value: "open", scalar: true }],
            limit: 1,
            offset: 0,
          });
          return {
            total: page.total,
            openFlags: flags.total,
            notes: page.items.map((row) => {
              const note = storedNote.parse(row.doc.note);
              if (
                note.marketplaceId !== config.marketplaceId ||
                note.targetType !== input.targetType ||
                note.targetId !== input.targetId
              ) {
                throw new CmsError("Private note scope is inconsistent.", "INTERNAL");
              }
              return view(row.id, z.int().positive().parse(row.doc._revision), note);
            }),
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceListMarketplaceVendorNoteRollup",
      method: "GET",
      access: "public",
      description: "List a vendor's products with private notes, without returning note text.",
      input: z.strictObject({
        sellerId: identity,
        limit: z.int().min(1).max(50).default(25),
        offset: z.int().nonnegative().default(0),
      }),
      async run(input, ctx) {
        if (!config.listVendorProducts) {
          throw new CmsError("Vendor product listing is not configured.", "NOT_CONFIGURED");
        }
        const listProducts = config.listVendorProducts;
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          await authorize(config, ctx, tx, "read", {
            targetType: "seller",
            targetId: input.sellerId,
          });
          const raw = await listProducts({ transaction: tx, ...input });
          const parsed = z
            .object({
              productIds: z.array(identity).max(input.limit),
              total: z.int().nonnegative(),
            })
            .safeParse(raw);
          if (
            !parsed.success ||
            new Set(parsed.data.productIds).size !== parsed.data.productIds.length ||
            (parsed.data.productIds.length > 0 &&
              input.offset + parsed.data.productIds.length > parsed.data.total) ||
            (parsed.data.productIds.length === 0 && input.offset < parsed.data.total)
          ) {
            throw new CmsError("Vendor product listing is inconsistent.", "INTERNAL");
          }
          await lock(tx);
          const products = [];
          for (const productId of parsed.data.productIds) {
            await authorize(config, ctx, tx, "read", {
              targetType: "product",
              targetId: productId,
            });
            const where = [
              {
                field: "marketplaceId",
                op: "eq" as const,
                value: config.marketplaceId,
                scalar: true,
              },
              { field: "targetType", op: "eq" as const, value: "product", scalar: true },
              { field: "targetId", op: "eq" as const, value: productId, scalar: true },
            ];
            const all = await tx.queryDocuments({
              collections: [collection],
              where,
              limit: 1,
              offset: 0,
            });
            if (!all.total) {
              continue;
            }
            const flags = await tx.queryDocuments({
              collections: [collection],
              where: [...where, { field: "state", op: "eq", value: "open", scalar: true }],
              limit: 1,
              offset: 0,
            });
            products.push({ productId, total: all.total, openFlags: flags.total });
          }
          const next = input.offset + parsed.data.productIds.length;
          return { products, nextOffset: next < parsed.data.total ? next : null };
        });
      },
    }),
    defineOp({
      name: "tancommerceCreateMarketplacePrivateNote",
      method: "POST",
      access: "public",
      description: "Create a private note or open red flag.",
      input: z.strictObject({
        ...target,
        requestId: z.uuid(),
        kind: z.enum(["note", "flag"]),
        body,
      }),
      async run(input, ctx) {
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const actor = await authorize(config, ctx, tx, "create", input);
          await lock(tx);
          const id = recordId(config.marketplaceId, input.requestId);
          const existing = await tx.getDocument(collection, id);
          if (existing) {
            const prior = storedNote.parse(existing.doc.note);
            if (
              existing.deletedAt ||
              prior.marketplaceId !== config.marketplaceId ||
              prior.targetType !== input.targetType ||
              prior.targetId !== input.targetId ||
              prior.authorId !== actor.id ||
              prior.kind !== input.kind ||
              prior.body !== input.body
            ) {
              throw new CmsError("Private note request ID was reused.", "CONFLICT");
            }
            return view(id, z.int().positive().parse(existing.doc._revision), prior);
          }
          const createdAuditId =
            "audit-" +
            createHash("sha256")
              .update(JSON.stringify([config.marketplaceId, `note:${id}:1:created`]))
              .digest("hex");
          if (await tx.getDocument(marketplaceAuditCollection.name, createdAuditId)) {
            throw new CmsError("Private note request ID was already used.", "CONFLICT");
          }
          const at = Date.now();
          const note = storedNote.parse({
            marketplaceId: config.marketplaceId,
            targetType: input.targetType,
            targetId: input.targetId,
            kind: input.kind,
            state: input.kind === "flag" ? "open" : "note",
            body: input.body,
            authorId: actor.id,
            authorName: actor.name,
            at,
            changedAt: at,
            changedBy: actor.id,
          });
          await putTransactionalDocument({
            tx,
            collection,
            id,
            title: input.targetId,
            existing: null,
            expectedRevision: 0,
            document: document(note),
          });
          await audit(tx, config, note, id, 1, actor.id, "created", at);
          return view(id, 1, note);
        });
      },
    }),
    defineOp({
      name: "tancommerceMigrateMarketplaceVendorNote",
      method: "POST",
      access: "public",
      description: "Move the host's legacy vendor note into the private timeline.",
      input: z.strictObject({ targetId: identity }),
      async run(input, ctx) {
        if (!config.consumeLegacyVendorNote) {
          throw new CmsError("Legacy vendor note migration is not configured.", "NOT_CONFIGURED");
        }
        const consume = config.consumeLegacyVendorNote;
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const scope = { targetType: "seller" as const, targetId: input.targetId };
          const actor = await authorize(config, ctx, tx, "migrate", scope);
          await lock(tx);
          const id =
            "note-" +
            createHash("sha256")
              .update(JSON.stringify([config.marketplaceId, "legacy-vendor-note", input.targetId]))
              .digest("hex");
          const existing = await tx.getDocument(collection, id);
          if (existing) {
            const prior = storedNote.parse(existing.doc.note);
            if (
              existing.deletedAt ||
              prior.marketplaceId !== config.marketplaceId ||
              prior.targetType !== "seller" ||
              prior.targetId !== input.targetId ||
              prior.source !== "migrated"
            ) {
              throw new CmsError("Legacy vendor note scope is inconsistent.", "CONFLICT");
            }
            return { outcome: "already_migrated" as const };
          }
          const auditId =
            "audit-" +
            createHash("sha256")
              .update(JSON.stringify([config.marketplaceId, `note:${id}:1:created`]))
              .digest("hex");
          if (await tx.getDocument(marketplaceAuditCollection.name, auditId)) {
            return { outcome: "already_migrated" as const };
          }
          const legacy = await consume({ transaction: tx, targetId: input.targetId });
          if (legacy === null || !legacy.trim()) {
            return { outcome: "no_legacy_note" as const };
          }
          const at = Date.now();
          const note = storedNote.parse({
            marketplaceId: config.marketplaceId,
            ...scope,
            kind: "note",
            state: "note",
            body: body.parse(legacy),
            source: "migrated",
            authorId: actor.id,
            authorName: actor.name,
            at,
            changedAt: at,
            changedBy: actor.id,
          });
          await putTransactionalDocument({
            tx,
            collection,
            id,
            title: input.targetId,
            existing: null,
            expectedRevision: 0,
            document: document(note),
          });
          await audit(tx, config, note, id, 1, actor.id, "created", at);
          return { outcome: "migrated" as const };
        });
      },
    }),
    defineOp({
      name: "tancommerceEditMarketplacePrivateNote",
      method: "POST",
      access: "public",
      description: "Edit a note or an open red flag.",
      input: mutation.extend({ body }),
      async run(input, ctx) {
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const actor = await authorize(config, ctx, tx, "edit", input);
          await lock(tx);
          const { row, note } = await readNote(tx, config, input);
          if (note.state === "solved") {
            throw new CmsError("Solved flags cannot be edited.", "CONFLICT");
          }
          const at = Date.now();
          const next = storedNote.parse({
            ...note,
            body: input.body,
            changedAt: at,
            changedBy: actor.id,
          });
          await putTransactionalDocument({
            tx,
            collection,
            id: input.id,
            title: input.targetId,
            existing: row,
            expectedRevision: input.expectedRevision,
            document: document(next),
          });
          await audit(
            tx,
            config,
            next,
            input.id,
            input.expectedRevision + 1,
            actor.id,
            "edited",
            at,
          );
          return view(input.id, input.expectedRevision + 1, next);
        });
      },
    }),
    defineOp({
      name: "tancommerceDeleteMarketplacePrivateNote",
      method: "POST",
      access: "public",
      description: "Delete a regular private note. Red flags cannot be deleted.",
      input: mutation,
      async run(input, ctx) {
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const actor = await authorize(config, ctx, tx, "delete", input);
          await lock(tx);
          const { note } = await readNote(tx, config, input);
          if (note.kind === "flag") {
            throw new CmsError("Red flags cannot be deleted.", "CONFLICT");
          }
          await tx.deleteDocument(collection, input.id);
          await audit(
            tx,
            config,
            note,
            input.id,
            input.expectedRevision + 1,
            actor.id,
            "deleted",
            Date.now(),
          );
          return { deleted: true };
        });
      },
    }),
    defineOp({
      name: "tancommerceSolveMarketplaceRedFlag",
      method: "POST",
      access: "public",
      description: "Solve an open red flag and retain its resolution.",
      input: mutation.extend({ resolution: z.string().trim().max(4000).optional() }),
      async run(input, ctx) {
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const actor = await authorize(config, ctx, tx, "solve", input);
          await lock(tx);
          const { row, note } = await readNote(tx, config, input);
          if (note.state !== "open") {
            throw new CmsError("Only open flags can be solved.", "CONFLICT");
          }
          const at = Date.now();
          const next = storedNote.parse({
            ...note,
            state: "solved",
            solvedBy: actor.id,
            solvedAt: at,
            changedAt: at,
            changedBy: actor.id,
            ...(input.resolution ? { resolution: input.resolution } : null),
          });
          await putTransactionalDocument({
            tx,
            collection,
            id: input.id,
            title: input.targetId,
            existing: row,
            expectedRevision: input.expectedRevision,
            document: document(next),
          });
          await audit(
            tx,
            config,
            next,
            input.id,
            input.expectedRevision + 1,
            actor.id,
            "solved",
            at,
          );
          return view(input.id, input.expectedRevision + 1, next);
        });
      },
    }),
  ] as const;
}

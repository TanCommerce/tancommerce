import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { orderCollection, orderNoteCollection } from "./collections/index.ts";

const orderNoteContext = systemContext("record an authorized private order note");
const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const noteSchema = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: idSchema,
  authorId: idSchema,
  note: z.string().trim().min(1).max(5000),
  createdAt: z.iso.datetime(),
  noteSortKey: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/),
});

type StoredAdminOrderNote = z.infer<typeof noteSchema>;
export type AdminOrderNote = Omit<StoredAdminOrderNote, "noteSortKey">;

function requestNoteId(orderId: string, authorId: string, requestId: string) {
  return createHash("sha256")
    .update(JSON.stringify([orderId, authorId, requestId]))
    .digest("hex");
}

function readNote(noteId: string, value: unknown): AdminOrderNote {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CmsError("Order notes are unavailable.", "CONFLICT");
  }
  const document = z.record(z.string(), z.unknown()).safeParse(value);
  if (
    !document.success ||
    document.data.published === true ||
    (document.data.publishAt !== undefined &&
      document.data.publishAt !== null &&
      document.data.publishAt !== "")
  ) {
    throw new CmsError("Order notes are unavailable.", "CONFLICT");
  }
  const parsed = noteSchema.safeParse({ noteId, ...document.data });
  if (!parsed.success) {
    throw new CmsError("Order notes are unavailable.", "CONFLICT");
  }
  const { noteSortKey: _noteSortKey, ...note } = parsed.data;
  return note;
}

async function requireAuthorizedOrder(input: {
  transaction: StorageOps;
  orderId: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const order = await input.transaction.getDocument(orderCollection.name, input.orderId);
  if (!order || order.deletedAt || order.doc.published === true) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }

  let allowed: boolean;
  try {
    allowed =
      (await input.authorize({
        transaction: input.transaction,
        orderId: input.orderId,
      })) === true;
  } catch {
    throw new CmsError("Order authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
}

/** Read internal notes only after rechecking the host's order grant in the same transaction. */
export async function listAuthorizedStoreOrderNotes(input: {
  orderId: string;
  cursor?: string;
  limit: number;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(input.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    await requireAuthorizedOrder({ ...input, transaction, orderId });
    let page;
    try {
      const cursor = input.cursor
        ? z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
            .parse(input.cursor)
        : undefined;
      page = await transaction.queryDocuments({
        collections: [orderNoteCollection.name],
        where: [
          { field: "orderId", value: orderId, scalar: true },
          ...(cursor
            ? [{ field: "noteSortKey", op: "lt" as const, value: cursor, scalar: true }]
            : []),
        ],
        sort: { field: "noteSortKey", dir: "desc" },
        limit: input.limit + 1,
      });
    } catch {
      throw new CmsError("Order notes are unavailable.", "INTERNAL");
    }
    const hasMore = page.items.length > input.limit;
    const rows = page.items.slice(0, input.limit);
    const items = rows.map((row) => readNote(row.id, row.doc));
    return {
      items,
      nextCursor: hasMore ? noteSchema.shape.noteSortKey.parse(rows.at(-1)?.doc.noteSortKey) : null,
    };
  });
}

/** Add an append-only, staff-private note with a per-order idempotency key. */
export async function addAuthorizedStoreOrderNote(input: {
  orderId: string;
  authorId: string;
  requestId: string;
  note: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(input.orderId);
  const authorId = idSchema.parse(input.authorId);
  const noteId = requestNoteId(orderId, authorId, input.requestId);
  const note = input.note.trim();
  const storage = await getCheckoutStorage();

  return storage.transaction(async (transaction) => {
    await requireAuthorizedOrder({ ...input, transaction, orderId });
    const previous = await transaction.getDocument(orderNoteCollection.name, noteId);
    if (previous) {
      if (previous.deletedAt) {
        throw new CmsError("The order note request was already used.", "CONFLICT");
      }
      const existing = readNote(noteId, previous.doc);
      if (
        existing.orderId !== orderId ||
        existing.authorId !== authorId ||
        existing.note !== note
      ) {
        throw new CmsError("The order note request ID was already used.", "CONFLICT");
      }
      return { status: "already_added" as const, note: existing };
    }

    const createdAt = new Date().toISOString();
    const noteSortKey = `${createdAt}#${noteId}`;
    const stored = { orderId, authorId, note, createdAt, noteSortKey, published: false };
    await commitDocument(orderNoteCollection.name, noteId, stored, {
      ctx: orderNoteContext,
      actor: "tancommerce-order-note",
      expectedRevision: 0,
      expectedPendingVersion: 0,
    });
    return {
      status: "added" as const,
      note: readNote(noteId, stored),
    };
  });
}

import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import {
  commitDocument,
  enqueueEvent,
  kickDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  customerOrderNoteCollection,
  orderCollection,
  orderNoteCollection,
} from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { loadMailIdentity } from "./mail-identity.ts";
import {
  applyOrderEmailTemplate,
  orderEmailBody,
  safeOrderNumber,
} from "./customer-order-email.ts";

const orderNoteContext = systemContext("record an authorized private order note");
const customerNoteContext = systemContext("record an authorized customer-visible order note");
const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const noteCursorSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/);
const noteSchema = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: idSchema,
  authorId: idSchema,
  note: z.string().trim().min(1).max(5000),
  createdAt: z.iso.datetime(),
  noteSortKey: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/),
});
const customerNoteSchema = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: idSchema,
  authorId: idSchema,
  note: z.string().trim().min(1).max(5000),
  recipientEmail: z.email().max(254),
  createdAt: z.iso.datetime(),
  noteSortKey: noteCursorSchema,
});

type StoredAdminOrderNote = z.infer<typeof noteSchema>;
export type AdminOrderNote = Omit<StoredAdminOrderNote, "noteSortKey">;
export type CustomerOrderNote = Pick<
  AdminOrderNote,
  "noteId" | "orderId" | "authorId" | "note" | "createdAt"
>;
export type ShopperOrderNote = Pick<CustomerOrderNote, "noteId" | "note" | "createdAt">;

function requestNoteId(orderId: string, authorId: string, requestId: string) {
  return createHash("sha256")
    .update(JSON.stringify([orderId, authorId, requestId]))
    .digest("hex");
}

function requestCustomerNoteId(orderId: string, authorId: string, requestId: string) {
  return createHash("sha256")
    .update(JSON.stringify([orderId, authorId, requestId, "customer-note"]))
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

function readCustomerNote(noteId: string, value: unknown): CustomerOrderNote {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CmsError("Customer order notes are unavailable.", "CONFLICT");
  }
  const document = z.record(z.string(), z.unknown()).safeParse(value);
  if (
    !document.success ||
    document.data.published === true ||
    (document.data.publishAt !== undefined &&
      document.data.publishAt !== null &&
      document.data.publishAt !== "")
  ) {
    throw new CmsError("Customer order notes are unavailable.", "CONFLICT");
  }
  const parsed = customerNoteSchema.safeParse({ noteId, ...document.data });
  if (!parsed.success) {
    throw new CmsError("Customer order notes are unavailable.", "CONFLICT");
  }
  const { noteSortKey: _noteSortKey, recipientEmail: _recipientEmail, ...note } = parsed.data;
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
  return order;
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
      const cursor = input.cursor ? noteCursorSchema.parse(input.cursor) : undefined;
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

async function listCustomerNotes(
  transaction: StorageOps,
  input: {
    orderId: string;
    cursor?: string;
    limit: number;
  },
): Promise<{ items: Array<CustomerOrderNote>; nextCursor: string | null }> {
  let page;
  try {
    const cursor = input.cursor ? noteCursorSchema.parse(input.cursor) : undefined;
    page = await transaction.queryDocuments({
      collections: [customerOrderNoteCollection.name],
      where: [
        { field: "orderId", value: input.orderId, scalar: true },
        ...(cursor
          ? [{ field: "noteSortKey", op: "lt" as const, value: cursor, scalar: true }]
          : []),
      ],
      sort: { field: "noteSortKey", dir: "desc" },
      limit: input.limit + 1,
    });
  } catch {
    throw new CmsError("Customer order notes are unavailable.", "INTERNAL");
  }
  const hasMore = page.items.length > input.limit;
  const rows = page.items.slice(0, input.limit);
  return {
    items: rows.map((row) => readCustomerNote(row.id, row.doc)),
    nextCursor: hasMore
      ? customerNoteSchema.shape.noteSortKey.parse(rows.at(-1)?.doc.noteSortKey)
      : null,
  };
}

/** List customer-visible notes after the caller has established order ownership. */
export function listOwnedCustomerOrderNotes(
  transaction: StorageOps,
  input: { orderId: string; cursor?: string; limit: number },
): Promise<{ items: Array<ShopperOrderNote>; nextCursor: string | null }> {
  return listCustomerNotes(transaction, input).then(({ items, nextCursor }) => ({
    items: items.map(({ noteId, note, createdAt }) => ({ noteId, note, createdAt })),
    nextCursor,
  }));
}

/** List customer-visible notes for a staff member with a current host order grant. */
export async function listAuthorizedStoreCustomerOrderNotes(input: {
  orderId: string;
  cursor?: string;
  limit: number;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(input.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    await requireAuthorizedOrder({ ...input, transaction, orderId });
    return listCustomerNotes(transaction, { ...input, orderId });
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

/** Save a customer-visible note and its notification event atomically. */
export async function addAuthorizedStoreCustomerOrderNote(input: {
  orderId: string;
  authorId: string;
  requestId: string;
  note: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(input.orderId);
  const authorId = idSchema.parse(input.authorId);
  const noteId = requestCustomerNoteId(orderId, authorId, input.requestId);
  const note = input.note.trim();
  const storage = await getCheckoutStorage();
  const result = await storage.transaction(async (transaction) => {
    const order = await requireAuthorizedOrder({ ...input, transaction, orderId });
    const previous = await transaction.getDocument(customerOrderNoteCollection.name, noteId);
    if (previous) {
      if (previous.deletedAt) {
        throw new CmsError("The customer note request was already used.", "CONFLICT");
      }
      const existing = readCustomerNote(noteId, previous.doc);
      if (
        existing.orderId !== orderId ||
        existing.authorId !== authorId ||
        existing.note !== note
      ) {
        throw new CmsError("The customer note request ID was already used.", "CONFLICT");
      }
      return { status: "already_queued" as const, note: existing };
    }
    const { notifications } = await loadMailIdentity();
    if (notifications.customerOrderNote && getMailAdapter() === noopMailAdapter) {
      throw new CmsError("Customer note delivery is not configured.", "NOT_CONFIGURED");
    }
    const recipientEmail = z.email().max(254).safeParse(order.doc.customerEmail);
    if (!recipientEmail.success) {
      throw new CmsError("The order has no deliverable customer email.", "NOT_CONFIGURED");
    }

    const createdAt = new Date().toISOString();
    const noteSortKey = `${createdAt}#${noteId}`;
    const stored = {
      orderId,
      authorId,
      note,
      recipientEmail: recipientEmail.data,
      createdAt,
      noteSortKey,
      published: false,
    };
    await commitDocument(customerOrderNoteCollection.name, noteId, stored, {
      ctx: customerNoteContext,
      actor: "tancommerce-customer-order-note",
      expectedRevision: 0,
      expectedPendingVersion: 0,
    });
    const eventId = await enqueueEvent(transaction, {
      type: "tancommerce.customer-order-note.created",
      documentId: noteId,
      actor: "tancommerce-customer-order-note",
      occurredAt: createdAt,
      payload: { noteId },
    });
    if (!eventId) {
      throw new CmsError("Customer note delivery is not configured.", "NOT_CONFIGURED");
    }
    return { status: "queued" as const, note: readCustomerNote(noteId, stored) };
  });
  kickDispatch();
  return result;
}

/** Deliver one outbox event to the contact address captured from the order. */
export async function deliverCustomerOrderNote(payload: unknown) {
  const parsed = z.strictObject({ noteId: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(payload);
  if (!parsed.success) {
    throw new Error("Customer order note delivery failed.");
  }
  const { notifications, templates } = await loadMailIdentity();
  if (!notifications.customerOrderNote) {
    return { sent: false, disabled: true };
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Customer order note delivery is not configured.");
  }
  try {
    const storage = await getCheckoutStorage();
    const saved = await storage.getDocument(customerOrderNoteCollection.name, parsed.data.noteId);
    if (!saved || saved.deletedAt) {
      return;
    }
    const document = customerNoteSchema.safeParse({ noteId: saved.id, ...saved.doc });
    if (
      !document.success ||
      saved.doc.published === true ||
      (saved.doc.publishAt !== undefined &&
        saved.doc.publishAt !== null &&
        saved.doc.publishAt !== "")
    ) {
      throw new Error("Customer order note data is unavailable.");
    }
    const order = await storage.getDocument(orderCollection.name, document.data.orderId);
    if (!order || order.deletedAt || order.doc.published === true) {
      throw new Error("Customer order note order is unavailable.");
    }
    const orderNumber = safeOrderNumber(order.doc.orderNumber, document.data.orderId);
    const text = `A note has been added to your order:\n\n${document.data.note}`;
    const body = orderEmailBody(text);
    const message = applyOrderEmailTemplate({
      defaultSubject: "A note about your order",
      orderNumber,
      template: templates.customerOrderNote,
      ...body,
    });
    await adapter.send({
      to: document.data.recipientEmail,
      ...message,
      idempotencyKey: `tancommerce-order-note-${document.data.noteId}`,
    });
  } catch {
    throw new Error("Customer order note delivery failed.");
  }
}

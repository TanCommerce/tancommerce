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
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  orderNoteCollection,
} from "./collections/index.ts";
import { productPurchaseEmailBody, readProductPurchaseNotes } from "./product-purchase-notes.ts";
import { applyOrderEmailTemplate, safeOrderNumber } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { MAIL_IDENTITY_ID, loadMailIdentity, readMailIdentity } from "./mail-identity.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { formatMoney } from "./money.ts";

const context = systemContext("record a staff-requested order details email");
const auditText = "Customer order details email requested.";
const orderIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function readEligibleOrder(tx: StorageOps, storeId: string, orderId: string) {
  const order = await tx.getDocument(orderCollection.name, orderId);
  const attempt = await tx.getDocument(checkoutAttemptCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.checkoutAttemptId !== orderId ||
    !attempt ||
    attempt.deletedAt ||
    attempt.doc.storeId !== storeId ||
    hasMarketplaceState(attempt.doc) ||
    hasMarketplaceState(order.doc) ||
    order.doc.salesChannel === "pos"
  ) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
  const parsed = z
    .object({
      orderNumber: z.string().min(1).max(256),
      customerEmail: z.email().max(254),
      status: z.enum(["processing", "paid", "fulfilled"]),
      paymentStatus: z.enum(["paid", "no_payment_required"]),
      amount: z.int().nonnegative().safe(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      items: z
        .array(
          z.object({
            variantId: z.string().min(1).max(200).optional(),
            quantity: z.int().positive().safe(),
            unitAmount: z.int().nonnegative().safe(),
          }),
        )
        .min(1)
        .max(500),
    })
    .safeParse(order.doc);
  let reservation: ReturnType<typeof readReservation>;
  try {
    reservation = readReservation(attempt.doc);
  } catch {
    throw new CmsError("Order details are unavailable.", "CONFLICT");
  }
  if (
    !parsed.success ||
    reservation.reservationState !== "consumed" ||
    reservation.paymentStatus !== parsed.data.paymentStatus ||
    reservation.quote.currency !== parsed.data.currency ||
    reservation.quote.payableAmount !== parsed.data.amount ||
    (parsed.data.paymentStatus === "paid" ? parsed.data.amount <= 0 : parsed.data.amount !== 0)
  ) {
    throw new CmsError(
      "Only confirmed paid orders with a customer email are supported.",
      "CONFLICT",
    );
  }
  return { ...parsed.data, noteItems: reservation.quote.items };
}

/** Queue a staff-requested copy for the recorded order address. */
export async function queueAuthorizedOrderDetailsEmail(input: {
  storeId: string;
  orderId: string;
  authorId: string;
  requestId: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = orderIdSchema.parse(input.orderId);
  const authorId = z.string().min(1).max(256).parse(input.authorId);
  const requestId = z.uuid().parse(input.requestId);
  const noteId = digest(
    JSON.stringify(["order-details-email", input.storeId, orderId, authorId, requestId]),
  );
  const storage = await getCheckoutStorage();
  const result = await storage.transaction(async (transaction) => {
    let allowed: boolean;
    try {
      allowed = (await input.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const order = await readEligibleOrder(transaction, input.storeId, orderId);
    const prior = await transaction.getDocument(orderNoteCollection.name, noteId);
    if (prior) {
      if (
        prior.deletedAt ||
        prior.doc.orderId !== orderId ||
        prior.doc.authorId !== authorId ||
        prior.doc.note !== auditText
      ) {
        throw new CmsError("The request ID was already used.", "CONFLICT");
      }
      return { status: "already_queued" as const };
    }
    const settings = readMailIdentity(
      await transaction.getDocument("store_settings", MAIL_IDENTITY_ID),
    );
    if (!settings.notifications.customerOrderDetails) {
      return { status: "disabled" as const };
    }
    if (getMailAdapter() === noopMailAdapter) {
      throw new CmsError("Order email delivery is not configured.", "NOT_CONFIGURED");
    }
    const createdAt = new Date().toISOString();
    await commitDocument(
      orderNoteCollection.name,
      noteId,
      {
        orderId,
        authorId,
        note: auditText,
        createdAt,
        noteSortKey: `${createdAt}#${noteId}`,
        published: false,
      },
      {
        ctx: context,
        actor: "tancommerce-order-details-email",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    const eventId = await enqueueEvent(transaction, {
      type: "tancommerce.order-details-email.requested",
      documentId: noteId,
      actor: "tancommerce-order-details-email",
      occurredAt: createdAt,
      payload: { noteId, storeId: input.storeId, recipientHash: digest(order.customerEmail) },
    });
    if (!eventId) {
      throw new CmsError("Order email delivery is not configured.", "NOT_CONFIGURED");
    }
    return { status: "queued" as const };
  });
  kickDispatch();
  return result;
}

/** Deliver only while the order, payment and recipient still match the request. */
export async function deliverRequestedOrderDetailsEmail(payload: unknown, storeId: string) {
  const parsed = z
    .strictObject({
      noteId: z.hash("sha256"),
      storeId: z.string(),
      recipientHash: z.hash("sha256"),
    })
    .parse(payload);
  if (parsed.storeId !== storeId) {
    throw new Error("Order details email store does not match.");
  }
  const { notifications, templates } = await loadMailIdentity();
  if (!notifications.customerOrderDetails) {
    return { sent: false, disabled: true };
  }
  const storage = await getCheckoutStorage();
  const message = await storage.transaction(async (tx) => {
    const note = await tx.getDocument(orderNoteCollection.name, parsed.noteId);
    if (!note || note.deletedAt || note.doc.published === true || note.doc.note !== auditText) {
      throw new Error("Order details email request is unavailable.");
    }
    const orderId = orderIdSchema.parse(note.doc.orderId);
    const order = await readEligibleOrder(tx, storeId, orderId);
    if (digest(order.customerEmail) !== parsed.recipientHash) {
      throw new Error("Order details email recipient changed.");
    }
    const number = safeOrderNumber(order.orderNumber, orderId);
    const lines = order.items.map(
      (item, index) =>
        `Item ${index + 1}: ${item.quantity} × ${formatMoney({ amount: item.unitAmount, currency: order.currency })}`,
    );
    const total = formatMoney({ amount: order.amount, currency: order.currency });
    const body = [`Order ${number}`, ...lines, `Order total: ${total}`].join("\n");
    return {
      to: order.customerEmail,
      ...applyOrderEmailTemplate({
        defaultSubject: `Order details for ${number}`,
        orderNumber: number,
        template: templates.customerOrderDetails,
        ...productPurchaseEmailBody(body, await readProductPurchaseNotes(tx, order.noteItems)),
      }),
      idempotencyKey: `tancommerce-order-details-${parsed.noteId}`,
    };
  });
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Order details email delivery is not configured.");
  }
  await adapter.send(message);
  return { sent: true };
}

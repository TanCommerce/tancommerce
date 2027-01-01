import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { productPurchaseEmailBody, readProductPurchaseNotes } from "./product-purchase-notes.ts";
import { applyOrderEmailTemplate, safeOrderNumber } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { loadMailIdentity } from "./mail-identity.ts";

const maxAttempts = 10;

function deliveryKey(storeId: string, orderId: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify([storeId, orderId, "customer-order-confirmation"]))
    .digest("hex");
  return `tancommerce-order-confirmation-${digest}`;
}

function customerOrderConfirmationUpdate(event: CmsEventEnvelope) {
  const changedFields = event.changedFields ?? [];
  if (changedFields.includes("status")) {
    const current = z
      .object({ status: z.string().optional() })
      .passthrough()
      .safeParse(event.payload);
    const previous = z
      .object({ status: z.string().optional() })
      .passthrough()
      .safeParse(event.previous);
    if (!current.success || !previous.success) {
      return false;
    }
    if (current.data.status !== previous.data.status) {
      return current.data.status === "processing" || current.data.status === "paid";
    }
  }
  if (
    changedFields.some((field) =>
      ["checkoutAttemptId", "customerEmail", "amount", "currency", "paymentStatus"].includes(field),
    )
  ) {
    return true;
  }
  return false;
}

/** Deliver a receipt only when the saved order and consumed checkout agree on payment. */
export async function deliverCustomerOrderConfirmation(
  storeId: string,
  event: Pick<CmsEventEnvelope, "documentId">,
) {
  const parsedId = z.string().min(1).max(256).safeParse(event.documentId);
  if (!parsedId.success) {
    return { sent: false };
  }

  const orderId = parsedId.data;
  const { notifications, templates } = await loadMailIdentity();
  if (!notifications.customerOrderConfirmation) {
    return { sent: false, disabled: true };
  }
  const storage = await getCheckoutStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.salesChannel === "pos"
  ) {
    return { sent: false };
  }
  const savedOrder = z
    .object({
      checkoutAttemptId: z.string().min(1),
      orderNumber: z.unknown().optional(),
      customerEmail: z.unknown().optional(),
      amount: z.int().nonnegative().safe(),
      currency: z.string().length(3),
      paymentStatus: z.enum(["paid", "no_payment_required"]),
      published: z.literal(false),
    })
    .passthrough()
    .safeParse(order.doc);
  if (!savedOrder.success || savedOrder.data.checkoutAttemptId !== orderId) {
    return { sent: false };
  }

  const email = z.email().max(254).safeParse(savedOrder.data.customerEmail);
  if (!email.success) {
    return { sent: false };
  }
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, orderId);
  if (!attempt || attempt.deletedAt || attempt.doc.published === true) {
    return { sent: false };
  }
  let reservation: ReturnType<typeof readReservation>;
  try {
    reservation = readReservation(attempt.doc);
  } catch {
    return { sent: false };
  }
  if (
    reservation.reservationState !== "consumed" ||
    reservation.paymentStatus !== savedOrder.data.paymentStatus ||
    reservation.quote.currency !== savedOrder.data.currency ||
    reservation.quote.payableAmount !== savedOrder.data.amount ||
    (savedOrder.data.paymentStatus === "paid" && savedOrder.data.amount <= 0) ||
    (savedOrder.data.paymentStatus === "no_payment_required" && savedOrder.data.amount !== 0)
  ) {
    return { sent: false };
  }

  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Customer order confirmation mail adapter is unavailable.");
  }
  const orderNumber = safeOrderNumber(savedOrder.data.orderNumber, orderId);
  const text =
    savedOrder.data.paymentStatus === "paid"
      ? `We received payment for order ${orderNumber}. Keep this message for your records.`
      : `Order ${orderNumber} is confirmed. No payment was due when you placed it.`;
  const notes = ["processing", "paid", "fulfilled"].includes(String(order.doc.status))
    ? await readProductPurchaseNotes(storage, reservation.quote.items)
    : [];
  try {
    await adapter.send({
      to: email.data,
      ...applyOrderEmailTemplate({
        defaultSubject: `Order confirmation for ${orderNumber}`,
        orderNumber,
        template: templates.customerOrderConfirmation,
        ...productPurchaseEmailBody(text, notes),
      }),
      idempotencyKey: deliveryKey(storeId, orderId),
    });
  } catch {
    throw new Error("Customer order confirmation delivery failed.");
  }
  return { sent: true };
}

/** Observe native order creation and updates without changing financial state. */
export function customerOrderConfirmationEventHandlers(
  storeId: string,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return (["document.created", "document.updated"] as const).map((eventType) =>
    defineEventHandler({
      id: `tancommerce.customer-order-confirmation-${eventType.endsWith("created") ? "created" : "updated"}-${suffix}`,
      on: eventType,
      collection: orderCollection.name,
      where: (event) => eventType === "document.created" || customerOrderConfirmationUpdate(event),
      maxAttempts,
      async run({ event }) {
        await deliverCustomerOrderConfirmation(storeId, event);
      },
    }),
  );
}

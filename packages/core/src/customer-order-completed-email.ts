import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { productPurchaseEmailBody, readProductPurchaseNotes } from "./product-purchase-notes.ts";
import { applyOrderEmailTemplate, safeOrderNumber } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { loadMailIdentity } from "./mail-identity.ts";

const maxAttempts = 10;

function deliveryKey(storeId: string, orderId: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify([storeId, orderId, "customer-order-completed"]))
    .digest("hex");
  return `tancommerce-order-completed-${digest}`;
}

function completedOrderEvent(event: CmsEventEnvelope) {
  const current = z
    .object({ status: z.string().optional() })
    .passthrough()
    .safeParse(event.payload);
  const previous = z
    .object({ status: z.string().optional() })
    .passthrough()
    .safeParse(event.previous);
  return (
    event.changedFields?.includes("status") === true &&
    current.success &&
    current.data.status === "fulfilled" &&
    previous.success &&
    previous.data.status !== "fulfilled"
  );
}

/** Deliver a completion notice only after the saved order and consumed checkout agree. */
export async function deliverCustomerOrderCompletedEmail(
  storeId: string,
  event: Pick<CmsEventEnvelope, "documentId">,
) {
  const parsedId = z.string().min(1).max(256).safeParse(event.documentId);
  if (!parsedId.success) {
    return { sent: false };
  }
  const orderId = parsedId.data;
  const { notifications, templates } = await loadMailIdentity();
  if (!notifications.customerOrderCompleted) {
    return { sent: false, disabled: true };
  }
  const storage = await getCheckoutStorage();
  const recipient = await storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (!order || order.deletedAt || order.doc.published === true) {
      return null;
    }
    const savedOrder = z
      .object({
        checkoutAttemptId: z.string().min(1),
        orderNumber: z.unknown().optional(),
        customerEmail: z.unknown().optional(),
        amount: z.int().nonnegative().safe(),
        currency: z.string().length(3),
        status: z.literal("fulfilled"),
        paymentStatus: z.enum(["paid", "no_payment_required"]),
        fulfillmentStatus: z.literal("ready"),
        published: z.literal(false),
      })
      .passthrough()
      .safeParse(order.doc);
    if (!savedOrder.success || savedOrder.data.checkoutAttemptId !== orderId) {
      return null;
    }
    const email = z.email().max(254).safeParse(savedOrder.data.customerEmail);
    if (!email.success) {
      return null;
    }
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    if (!attempt || attempt.deletedAt || attempt.doc.published === true) {
      return null;
    }
    if (hasMarketplaceState(attempt.doc)) {
      return null;
    }
    let reservation: ReturnType<typeof readReservation>;
    try {
      reservation = readReservation(attempt.doc);
    } catch {
      return null;
    }
    if (
      reservation.reservationState !== "consumed" ||
      reservation.paymentStatus !== savedOrder.data.paymentStatus ||
      reservation.quote.currency !== savedOrder.data.currency ||
      reservation.quote.payableAmount !== savedOrder.data.amount ||
      (savedOrder.data.paymentStatus === "paid" && savedOrder.data.amount <= 0) ||
      (savedOrder.data.paymentStatus === "no_payment_required" && savedOrder.data.amount !== 0)
    ) {
      return null;
    }
    return {
      email: email.data,
      orderNumber: savedOrder.data.orderNumber,
      notes: await readProductPurchaseNotes(transaction, reservation.quote.items),
    };
  });
  if (!recipient) {
    return { sent: false };
  }

  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Customer order completion mail adapter is unavailable.");
  }
  const orderNumber = safeOrderNumber(recipient.orderNumber, orderId);
  try {
    await adapter.send({
      to: recipient.email,
      ...applyOrderEmailTemplate({
        defaultSubject: `Your order ${orderNumber} is complete`,
        orderNumber,
        template: templates.customerOrderCompleted,
        ...productPurchaseEmailBody(
          `Order ${orderNumber} has been completed. Thank you for shopping with us.`,
          recipient.notes,
        ),
      }),
      idempotencyKey: deliveryKey(storeId, orderId),
    });
  } catch {
    throw new Error("Customer order completion email delivery failed.");
  }
  return { sent: true };
}

/** Observe one transition into the complete state and keep mail failures retryable. */
export function customerOrderCompletedEventHandlers(
  storeId: string,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.customer-order-completed-${suffix}`,
      on: "document.updated",
      collection: orderCollection.name,
      where: completedOrderEvent,
      maxAttempts,
      async run({ event }) {
        await deliverCustomerOrderCompletedEmail(storeId, event);
      },
    }),
  ];
}

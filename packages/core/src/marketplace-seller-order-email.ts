import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { orderEmailBody, safeOrderNumber } from "./customer-order-email.ts";
import type { MarketplaceSellerOrderEmailOptions } from "./types.ts";

const orderIdSchema = z.string().min(1).max(256);

export async function deliverMarketplaceSellerOrderEmails(
  storeId: string,
  documentId: string | undefined,
  options: MarketplaceSellerOrderEmailOptions,
) {
  const parsed = orderIdSchema.safeParse(documentId);
  if (!parsed.success) {
    return;
  }
  const orderId = parsed.data;
  const storage = await getCheckoutStorage();
  const notices = await storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    const checkout = orderIdSchema.safeParse(order?.doc.checkoutAttemptId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published !== false ||
      !checkout.success ||
      order.doc.paymentStatus !== "paid" ||
      order.doc.fulfillmentStatus !== "ready" ||
      (order.doc.status !== "processing" && order.doc.status !== "paid")
    ) {
      return [];
    }
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, checkout.data);
    if (
      !attempt ||
      attempt.deletedAt ||
      attempt.doc.published !== false ||
      attempt.doc.storeId !== storeId ||
      attempt.doc.marketplaceEnabled !== true ||
      attempt.doc.paymentStatus !== "paid"
    ) {
      return [];
    }
    const reservation = readReservation(attempt.doc);
    const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
    if (
      reservation.reservationState !== "consumed" ||
      reservation.quote.payableAmount !== allocation.payableAmount ||
      reservation.quote.currency !== allocation.currency ||
      order.doc.amount !== allocation.payableAmount ||
      order.doc.currency !== allocation.currency
    ) {
      return [];
    }

    const quoteLines = new Map(reservation.quote.items.map((item) => [item.variantId, item]));
    const ownLines = new Map<string, Map<string, number>>();
    const allocatedQuantities = new Map<string, number>();
    for (const range of allocation.ranges) {
      const source = quoteLines.get(range.lineId);
      if (!source || source.quantity < range.end) {
        return [];
      }
      allocatedQuantities.set(range.lineId, range.end);
      if (range.sellerId) {
        const items = ownLines.get(range.sellerId) ?? new Map<string, number>();
        items.set(range.lineId, (items.get(range.lineId) ?? 0) + range.end - range.start);
        ownLines.set(range.sellerId, items);
      }
    }
    if (
      quoteLines.size !== reservation.quote.items.length ||
      reservation.quote.items.some(
        (item) => allocatedQuantities.get(item.variantId) !== item.quantity,
      )
    ) {
      return [];
    }

    const orderNumber = safeOrderNumber(order.doc.orderNumber, orderId);
    const notices = [];
    for (const seller of allocation.sellers) {
      const recipient = await options.resolveRecipient({
        transaction,
        marketplaceId: allocation.marketplaceId,
        sellerId: seller.sellerId,
        orderId,
      });
      if (recipient === null) {
        continue;
      }
      const email = z.email().max(254).parse(recipient);
      const quantities = ownLines.get(seller.sellerId);
      if (!quantities) {
        continue;
      }
      const digest = createHash("sha256")
        .update(JSON.stringify([storeId, allocation.marketplaceId, orderId, seller.sellerId]))
        .digest("hex");
      const items = [...quantities].map(([line, quantity]) => `${quantity} × ${line}`).join(", ");
      notices.push({
        to: email,
        subject: `New marketplace order ${orderNumber}`,
        ...orderEmailBody(
          `Order ${orderNumber} is ready. Your items: ${items}. Sign in to seller orders for details.`,
        ),
        idempotencyKey: `tancommerce-seller-order-${digest}`,
      });
    }
    return notices;
  });
  if (notices.length === 0) {
    return;
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Marketplace seller order mail adapter is unavailable.");
  }
  try {
    for (const notice of notices) {
      await adapter.send(notice);
    }
  } catch {
    throw new Error("Marketplace seller order email delivery failed.");
  }
}

export function marketplaceSellerOrderEmailHandlers(
  storeId: string,
  options: MarketplaceSellerOrderEmailOptions,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return (["document.created", "document.updated"] as const).map((eventType) =>
    defineEventHandler({
      id: `tancommerce.seller-order-email-${eventType.endsWith("created") ? "created" : "updated"}-${suffix}`,
      on: eventType,
      collection: orderCollection.name,
      where: (event) =>
        eventType === "document.created" ||
        event.changedFields?.includes("paymentStatus") === true ||
        event.changedFields?.includes("fulfillmentStatus") === true ||
        event.changedFields?.includes("status") === true,
      maxAttempts: 10,
      async run({ event }) {
        await deliverMarketplaceSellerOrderEmails(storeId, event.documentId, options);
      },
    }),
  );
}

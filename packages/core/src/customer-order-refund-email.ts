import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { orderCollection } from "./collections/index.ts";
import {
  applyOrderEmailTemplate,
  orderEmailBody,
  safeOrderNumber,
} from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { loadMailIdentity } from "./mail-identity.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";

const ledgerPayload = z.object({ refundLedger: z.unknown().optional() });
const savedOrderSchema = z.object({
  published: z.literal(false),
  orderNumber: z.unknown().optional(),
  customerEmail: z.email().max(254),
  currency: z.string().regex(/^[A-Z]{3}$/),
  paymentStatus: z.enum(["partially_refunded", "refunded"]),
  refundLedger: orderRefundLedgerSchema,
});

function recordedRefunds(payload: unknown, orderId: string) {
  const order = ledgerPayload.safeParse(payload);
  if (!order.success) {
    return [];
  }
  const ledger = orderRefundLedgerSchema.safeParse(order.data.refundLedger);
  return ledger.success && ledger.data.orderId === orderId
    ? ledger.data.entries.filter((entry) => entry.status === "recorded")
    : [];
}

async function deliverRefunds(storeId: string, event: CmsEventEnvelope) {
  const orderId = event.documentId;
  if (!orderId || !ledgerPayload.safeParse(event.previous).success) {
    return;
  }
  const previousIds = new Set(
    recordedRefunds(event.previous, orderId).map((entry) => entry.requestId),
  );
  const addedIds = new Set(
    recordedRefunds(event.payload, orderId)
      .filter((entry) => !previousIds.has(entry.requestId))
      .map((entry) => entry.requestId),
  );
  if (addedIds.size === 0) {
    return;
  }
  const { notifications, templates } = await loadMailIdentity();
  if (!notifications.customerOrderRefund) {
    return;
  }

  const storage = await getCheckoutStorage();
  const savedOrder = await storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    return order && !order.deletedAt ? savedOrderSchema.safeParse(order.doc) : null;
  });
  if (!savedOrder?.success || savedOrder.data.refundLedger.orderId !== orderId) {
    return;
  }
  const order = savedOrder.data;
  const orderNumber = safeOrderNumber(order.orderNumber, orderId);
  const adapter = getMailAdapter();
  for (const entry of order.refundLedger.entries) {
    if (
      entry.status !== "recorded" ||
      !addedIds.has(entry.requestId) ||
      entry.currency !== order.currency
    ) {
      continue;
    }
    if (adapter === noopMailAdapter) {
      throw new Error("Customer refund mail adapter is unavailable.");
    }
    const digest = createHash("sha256")
      .update(JSON.stringify([storeId, orderId, entry.requestId]))
      .digest("hex");
    const text = `A refund was recorded for order ${orderNumber}. Contact the store if you have questions about this refund.`;
    try {
      await adapter.send({
        to: order.customerEmail,
        ...applyOrderEmailTemplate({
          defaultSubject: `Refund for order ${orderNumber}`,
          orderNumber,
          template: templates.customerOrderRefund,
          ...orderEmailBody(text),
        }),
        idempotencyKey: `tancommerce-order-refund-${digest}`,
      });
    } catch {
      throw new Error("Customer refund email delivery failed.");
    }
  }
}

export function customerOrderRefundEventHandler(storeId: string): EventHandlerDefinition {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return defineEventHandler({
    id: `tancommerce.customer-order-refund-${suffix}`,
    on: "document.updated",
    collection: orderCollection.name,
    where: (event) =>
      event.changedFields?.includes("refundLedger") === true &&
      event.changedFields.includes("refundedAmount"),
    maxAttempts: 10,
    async run({ event }) {
      await deliverRefunds(storeId, event);
    },
  });
}

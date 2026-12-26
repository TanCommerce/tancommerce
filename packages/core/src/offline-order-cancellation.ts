import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  offlinePaymentReceiptCollection,
  orderCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { offlineOrderSnapshotSchema } from "./offline-payment.ts";

const context = systemContext("cancel an authorized unpaid offline order");
const revision = z.int().positive().safe();
const lineSchema = z
  .object({
    variantId: z.string().min(1).max(256),
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().positive().safe().optional(),
  })
  .refine((line) => (line.backorderedQuantity ?? 0) <= line.quantity);

const emptyCollection = (value: unknown) =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

const emptyText = (value: unknown) => value === undefined || value === null || value === "";

export async function cancelUnpaidOfflineOrder(storeKey: string, orderId: string, actorId: string) {
  const actor = z.string().trim().min(1).max(200).parse(actorId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const order = await tx.getDocument(orderCollection.name, orderId);
    const snapshot = offlineOrderSnapshotSchema.safeParse(order?.doc.offlinePayment);
    if (
      !order ||
      order.deletedAt ||
      order.doc.offlineStoreKey !== storeKey ||
      order.doc.checkoutAttemptId !== orderId ||
      !snapshot.success ||
      order.doc.amount !== snapshot.data.dueAmount ||
      order.doc.currency !== snapshot.data.currency
    ) {
      throw new CmsError("Offline order not found.", "NOT_FOUND");
    }
    const receipt = await tx.getDocument(offlinePaymentReceiptCollection.name, orderId);
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, orderId);
    if (
      receipt ||
      !attempt ||
      attempt.deletedAt ||
      attempt.doc.storeId !== storeKey ||
      hasMarketplaceState(attempt.doc) ||
      hasMarketplaceState(order.doc) ||
      !emptyCollection(order.doc.refundLedger) ||
      !emptyCollection(order.doc.providerPaymentIdentity) ||
      !emptyCollection(attempt.doc.providerAttempt) ||
      !emptyText(order.doc.stripePaymentIntentId) ||
      !emptyText(order.doc.providerPaymentKey) ||
      !emptyText(attempt.doc.stripeSessionId) ||
      !emptyCollection(attempt.doc.stripeSessionOptions)
    ) {
      throw new CmsError("Offline order cannot be cancelled safely.", "CONFLICT");
    }
    const reservation = readReservation(attempt.doc);
    if (
      order.doc.status === "cancelled" &&
      order.doc.paymentStatus === "unpaid" &&
      attempt.doc.releaseReason === "offline_order_cancelled" &&
      reservation.reservationState === "released" &&
      reservation.paymentStatus === "failed"
    ) {
      return { orderId, status: "cancelled" as const };
    }
    if (
      snapshot.data.method === "cod" ||
      order.doc.status !== "on-hold" ||
      order.doc.paymentStatus !== "unpaid" ||
      order.doc.fulfillmentStatus !== "ready" ||
      (order.doc.refundedAmount ?? 0) !== 0 ||
      !emptyCollection(order.doc.carrierShipments) ||
      !emptyCollection(order.doc.carrierShipmentReferences) ||
      reservation.reservationState !== "consumed" ||
      reservation.paymentStatus !== "pending"
    ) {
      throw new CmsError(
        "Only unfulfilled, unpaid bank-transfer or cheque orders can be cancelled.",
        "CONFLICT",
      );
    }
    const lines = z.array(lineSchema).max(500).parse(order.doc.items);
    const effects = z.array(z.string()).parse(attempt.doc.completedEffects);
    const byVariant = new Map(lines.map((line) => [line.variantId, line]));
    const quote = new Map(reservation.quote.items.map((line) => [line.variantId, line.quantity]));
    if (
      byVariant.size !== lines.length ||
      quote.size !== lines.length ||
      lines.some((line) => quote.get(line.variantId) !== line.quantity)
    ) {
      throw new CmsError("Original order inventory details are inconsistent.", "CONFLICT");
    }
    const ids = effects
      .filter((effect) => effect.startsWith("inventory:"))
      .map((effect) => effect.slice(10));
    if (new Set(ids).size !== ids.length || ids.some((id) => !byVariant.has(id))) {
      throw new CmsError("Original order inventory details are inconsistent.", "CONFLICT");
    }
    const variants = await tx.getDocuments(productVariantCollection.name, [...ids].sort());
    if (variants.length !== ids.length) {
      throw new CmsError("Tracked inventory is unavailable.", "CONFLICT");
    }
    for (const variant of variants) {
      const line = byVariant.get(variant.id);
      const inventory = z.int().nonnegative().safe().safeParse(variant.doc.inventory);
      const restore = line ? line.quantity - (line.backorderedQuantity ?? 0) : 0;
      if (
        variant.deletedAt ||
        (variant.doc.trackInventory !== undefined && variant.doc.trackInventory !== true) ||
        !inventory.success ||
        restore <= 0 ||
        !Number.isSafeInteger(inventory.data + restore)
      ) {
        throw new CmsError("Tracked inventory is unavailable.", "CONFLICT");
      }
      await commitDocument(
        productVariantCollection.name,
        variant.id,
        { ...variant.doc, inventory: inventory.data + restore },
        {
          ctx: context,
          actor: "tancommerce-offline-cancel:" + actor,
          expectedRevision: revision.parse(variant.doc._revision),
          expectedPendingVersion: 0,
        },
      );
    }
    await commitDocument(
      orderCollection.name,
      orderId,
      { ...order.doc, status: "cancelled", published: false },
      {
        ctx: context,
        actor: "tancommerce-offline-cancel:" + actor,
        expectedRevision: revision.parse(order.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    await commitDocument(
      checkoutAttemptCollection.name,
      orderId,
      {
        ...attempt.doc,
        reservationState: "released",
        paymentStatus: "failed",
        releaseReason: "offline_order_cancelled",
        completedEffects: [...effects, "offline_cancelled"],
        published: false,
      },
      {
        ctx: context,
        actor: "tancommerce-offline-cancel:" + actor,
        expectedRevision: revision.parse(attempt.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { orderId, status: "cancelled" as const };
  });
}

import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDeletion, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  storeSettingsCollection,
} from "./collections/index.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import {
  ORDER_RETENTION_ID,
  orderRetentionFromRecord,
  planOrderRetention,
} from "./order-retention.ts";

const subjectSchema = z.strictObject({
  store: z.string().min(1).max(200),
  orderId: z.string().min(1).max(200),
  requestId: z.uuid(),
});
export type OrderTrashRetentionSubject = z.infer<typeof subjectSchema>;

/**
 * The host must verify store ownership, current legal holds and the actual status
 * transition time, and check for unresolved external payment, fulfillment and
 * inventory obligations. Authorization is repeated inside each transaction.
 */
export type OrderTrashRetentionAuthorization = (
  input: OrderTrashRetentionSubject & { action: "preview" | "trash" },
) => Promise<{ authorized: boolean; onHold: boolean; statusChangedAt: number }>;

function hasEvidence(value: unknown) {
  return !(
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

async function processTrash(
  input: OrderTrashRetentionSubject,
  authorize: OrderTrashRetentionAuthorization,
  previewToken?: string,
) {
  const subject = subjectSchema.parse(input);
  const storage = await getCheckoutStorage();
  const result = await storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Order trash retention requires collection locks.", "NOT_CONFIGURED");
    }
    for (const collection of [
      checkoutAttemptCollection.name,
      orderCollection.name,
      storeSettingsCollection.name,
    ].sort()) {
      await tx.lockCollection(collection);
    }
    const authorization = await authorize({
      ...subject,
      action: previewToken ? "trash" : "preview",
    });
    if (authorization.authorized !== true) {
      throw new CmsError("The host did not authorize this order request.", "FORBIDDEN");
    }
    const order = await tx.getDocument(orderCollection.name, subject.orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published === true ||
      typeof order.doc.checkoutAttemptId !== "string" ||
      !order.doc.checkoutAttemptId ||
      (order.doc.salesChannel !== undefined &&
        order.doc.salesChannel !== null &&
        order.doc.salesChannel !== "online") ||
      hasMarketplaceState(order.doc) ||
      [
        "stripePaymentIntentId",
        "providerPaymentIdentity",
        "providerPaymentKey",
        "offlinePayment",
        "offlineStoreKey",
        "historicalPayment",
        "historicalPaymentKey",
        "historicalRefund",
        "historicalRefundKey",
        "historicalRefundSourceKey",
        "historicalShipping",
        "carrierShipmentReferences",
        "carrierShipments",
        "fulfillmentLedger",
        "refundLedger",
        "downloadSnapshot",
        "marketplaceSettlementEventId",
      ].some((field) => hasEvidence(order.doc[field])) ||
      (order.doc.refundedAmount !== undefined &&
        order.doc.refundedAmount !== null &&
        order.doc.refundedAmount !== 0) ||
      (order.doc.marketplaceRefundedAmount !== undefined &&
        order.doc.marketplaceRefundedAmount !== null &&
        order.doc.marketplaceRefundedAmount !== 0) ||
      (await tx.getPendingFor(orderCollection.name, subject.orderId))
    ) {
      throw new CmsError("Order trash retention is unsupported for this order.", "CONFLICT");
    }
    const attempt = await tx.getDocument(
      checkoutAttemptCollection.name,
      order.doc.checkoutAttemptId,
    );
    if (attempt) {
      const doc = attempt.doc;
      if (
        attempt.deletedAt ||
        doc.published === true ||
        doc.storeId !== subject.store ||
        doc.reservationState !== "released" ||
        (doc.paymentStatus !== "failed" && doc.paymentStatus !== "expired") ||
        hasMarketplaceState(doc) ||
        [
          "providerIdentity",
          "providerAttempt",
          "providerReferenceKey",
          "providerSessionKey",
          "stripeAccountId",
          "stripeIdempotencyKey",
          "stripeSessionId",
          "stripeSessionOptions",
          "stripeTaxCalculation",
          "stripeTaxTransaction",
          "stripeTaxReversals",
          "posCash",
          "downloadSnapshot",
          "completedEffects",
        ].some((field) => hasEvidence(doc[field])) ||
        (await tx.getPendingFor(checkoutAttemptCollection.name, order.doc.checkoutAttemptId))
      ) {
        throw new CmsError("Order trash retention is unsupported for this checkout.", "CONFLICT");
      }
    }
    const policy = orderRetentionFromRecord(
      await tx.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID),
    );
    const status = z.enum(["pending", "cancelled"]).safeParse(order.doc.status);
    const paymentStatus = z.enum(["unpaid", "failed"]).safeParse(order.doc.paymentStatus);
    if (!status.success || !paymentStatus.success) {
      throw new CmsError("Order is not eligible for retention trash.", "CONFLICT");
    }
    const decision = planOrderRetention({
      policy: policy.policy,
      status: status.data,
      paymentStatus: paymentStatus.data,
      statusChangedAt: authorization.statusChangedAt,
      now: Date.now(),
      onHold: authorization.onHold,
    });
    if (decision.action !== "trash" || decision.eligibleAt === undefined) {
      throw new CmsError("Order is not eligible for retention trash.", "CONFLICT");
    }
    const token = createHash("sha256")
      .update(
        JSON.stringify([
          subject,
          policy.version,
          authorization.statusChangedAt,
          order.doc,
          attempt?.doc ?? null,
        ]),
      )
      .digest("hex");
    if (!previewToken) {
      return { eligibleAt: decision.eligibleAt, previewToken: token };
    }
    if (previewToken !== token) {
      throw new CmsError("Order changed. Preview again.", "CONFLICT");
    }
    await commitDeletion(
      tx,
      orderCollection.name,
      subject.orderId,
      {
        actor: "tancommerce-order-retention",
        summary: `Trash unpaid order for retention request ${subject.requestId}.`,
      },
      new Date().toISOString(),
    );
    return { trashed: true as const };
  });
  if ("trashed" in result) {
    // Acquiring storage after commit lets the CMS dispatch its durable outbox.
    // A dispatch failure must not turn a committed deletion into a failed request.
    await getStorage().catch(() => undefined);
  }
  return result;
}

/** Preview a reversible CMS trash operation for an eligible unpaid order. */
export async function previewOrderTrashRetention(
  input: OrderTrashRetentionSubject,
  authorize: OrderTrashRetentionAuthorization,
) {
  const result = await processTrash(input, authorize);
  if (!result.previewToken || result.eligibleAt === undefined) {
    throw new CmsError("Order trash preview is unavailable.", "INTERNAL");
  }
  return { eligibleAt: result.eligibleAt, previewToken: result.previewToken };
}

/** Trash a freshly authorized, unchanged order without purging its CMS history. */
export function trashOrderForRetention(
  input: OrderTrashRetentionSubject & { previewToken: string },
  authorize: OrderTrashRetentionAuthorization,
) {
  const { previewToken, ...subject } = input;
  z.hash("sha256").parse(previewToken);
  return processTrash(subject, authorize, previewToken);
}

import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { enqueueEvent, kickDispatch } from "@tanstack/cms-core/server";
import {
  stripeDisputeAlertEvent,
  actionableStripeDisputeStatuses,
} from "./stripe-dispute-alert.ts";
import { z } from "zod";
import type { StripeCheckoutClient } from "./checkout-capture.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  stripeOrderDisputeCollection,
} from "./collections/index.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

export const stripeOrderDisputeEvent = z.enum([
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
]);

const noticeSchema = z.object({
  id: z.string().regex(/^evt_[a-zA-Z0-9]+$/),
  created: z.int().positive(),
  livemode: z.boolean(),
  data: z.object({
    object: z.object({ object: z.literal("dispute"), id: z.string().regex(/^du_[a-zA-Z0-9]+$/) }),
  }),
});

const paymentIntentId = z.string().regex(/^pi_[a-zA-Z0-9_]+$/);
const disputeSchema = z.object({
  object: z.literal("dispute"),
  id: z.string(),
  livemode: z.boolean(),
  payment_intent: z.union([paymentIntentId, z.object({ id: paymentIntentId })]).nullable(),
  amount: z.int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  status: z.string().regex(/^[a-z_]+$/),
  evidence_details: z.object({ due_by: z.int().nonnegative().max(253_402_300_799).nullable() }),
});

export async function observeStripeOrderDispute(event: unknown, stripe: StripeCheckoutClient) {
  const notice = noticeSchema.safeParse(event);
  if (!notice.success || stripe.livemode !== notice.data.livemode) {
    return;
  }

  const { id: eventId, created: eventCreated, livemode } = notice.data;
  const disputeId = notice.data.data.object.id;
  const stripeAccountId = await stripe.accountId();
  if (!/^acct_[a-zA-Z0-9]+$/.test(stripeAccountId)) {
    throw new CmsError("Stripe dispute account identity is unavailable.", "CONFLICT");
  }
  const id = createHash("sha256")
    .update(JSON.stringify([stripeAccountId, livemode, eventId]))
    .digest("hex");
  const collection = stripeOrderDisputeCollection.name;
  const storage = await getCheckoutStorage();
  if (await storage.getDocument(collection, id)) {
    return;
  }
  const dispute = disputeSchema.parse(await stripe.retrieveDispute(disputeId));
  if (dispute.id !== disputeId || dispute.livemode !== livemode) {
    throw new CmsError("Stripe dispute identity does not match the event.", "CONFLICT");
  }
  const intent = dispute.payment_intent;
  if (!intent) {
    return;
  }
  const currency = dispute.currency.toUpperCase();
  const dueBy = dispute.evidence_details.due_by;

  const queued = await storage.transaction(async (tx) => {
    const matches = await tx.queryDocuments({
      collections: [orderCollection.name],
      where: [
        {
          field: "stripePaymentIntentId",
          value: typeof intent === "string" ? intent : intent.id,
          scalar: true,
        },
      ],
      limit: 2,
    });
    const order = matches.items.length === 1 ? matches.items[0] : undefined;
    if (
      !order ||
      order.deletedAt ||
      typeof order.doc.checkoutAttemptId !== "string" ||
      hasMarketplaceState(order.doc) ||
      !hasCapturedOrderPayment(order.doc.paymentStatus)
    ) {
      return;
    }
    const attempt = await tx.getDocument(
      checkoutAttemptCollection.name,
      order.doc.checkoutAttemptId,
    );
    if (
      !attempt ||
      attempt.deletedAt ||
      hasMarketplaceState(attempt.doc) ||
      attempt.doc.stripeAccountId !== stripeAccountId ||
      !z.object({ livemode: z.literal(livemode) }).safeParse(attempt.doc.stripeSessionOptions)
        .success
    ) {
      return;
    }
    const { quote, paymentStatus } = readReservation(attempt.doc);
    if (
      paymentStatus !== "paid" ||
      quote.currency !== currency ||
      dispute.amount > (quote.payableAmount ?? 0)
    ) {
      return;
    }
    if (!tx.lockCollection) {
      throw new CmsError("Stripe dispute intake requires collection locks.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(collection);
    if (await tx.getDocument(collection, id)) {
      return;
    }
    const actionable = actionableStripeDisputeStatuses.safeParse(dispute.status).success;
    const previous = actionable
      ? await tx.queryDocuments({
          collections: [collection],
          where: [
            { field: "disputeId", value: disputeId, scalar: true },
            { field: "stripeAccountId", value: stripeAccountId, scalar: true },
            { field: "livemode", value: livemode, scalar: true },
            {
              field: "status",
              op: "in",
              value: actionableStripeDisputeStatuses.options,
              scalar: true,
            },
          ],
          limit: 1,
        })
      : null;
    await putTransactionalDocument({
      tx,
      collection,
      id,
      title: disputeId,
      existing: null,
      expectedRevision: 0,
      document: {
        published: false,
        orderId: order.id,
        disputeId,
        stripeAccountId,
        livemode,
        eventId,
        eventCreated,
        status: dispute.status,
        amount: dispute.amount,
        currency,
        ...(dueBy ? { evidenceDueAt: new Date(dueBy * 1000).toISOString() } : null),
      },
    });
    if (previous?.items.length === 0) {
      return enqueueEvent(tx, {
        type: stripeDisputeAlertEvent,
        collection,
        documentId: id,
        actor: "tancommerce-stripe-dispute",
        occurredAt: new Date().toISOString(),
        payload: { observationId: id },
      });
    }
  });
  if (queued) {
    kickDispatch();
  }
}

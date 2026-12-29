import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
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
export type OrderContactRetentionSubject = z.infer<typeof subjectSchema>;

/** The host verifies authority, current legal holds and the status transition time. */
export type OrderContactRetentionAuthorization = (
  input: OrderContactRetentionSubject & { action: "preview" | "redact" },
) => Promise<{ authorized: boolean; onHold: boolean; statusChangedAt: number }>;

const context = systemContext("redact authorized current order checkout contact fields");
const revision = z.int().positive().safe();
const orderFields = ["customerEmail", "customerNote"] as const;
const attemptFields = [
  "customerEmail",
  "customerNote",
  "shippingDestination",
  "shippingStreet",
  "billingCountry",
] as const;

function hasContact(value: unknown) {
  return (
    value !== undefined &&
    value !== null &&
    value !== "" &&
    !(typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

async function processContact(
  input: OrderContactRetentionSubject,
  authorize: OrderContactRetentionAuthorization,
  previewToken?: string,
) {
  const subject = subjectSchema.parse(input);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Order contact retention requires collection locks.", "NOT_CONFIGURED");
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
      action: previewToken ? "redact" : "preview",
    });
    if (authorization.authorized !== true) {
      throw new CmsError("The host did not authorize this order request.", "FORBIDDEN");
    }
    const order = await tx.getDocument(orderCollection.name, subject.orderId);
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, subject.orderId);
    if (
      !order ||
      !attempt ||
      order.deletedAt ||
      attempt.deletedAt ||
      order.doc.published === true ||
      attempt.doc.published === true ||
      order.doc.checkoutAttemptId !== subject.orderId ||
      attempt.doc.storeId !== subject.store ||
      attempt.doc.reservationState !== "consumed" ||
      attempt.doc.paymentStatus !== "paid" ||
      (order.doc.salesChannel !== undefined &&
        order.doc.salesChannel !== null &&
        order.doc.salesChannel !== "online") ||
      hasMarketplaceState(order.doc) ||
      hasMarketplaceState(attempt.doc) ||
      hasContact(attempt.doc.billingDestination) ||
      hasContact(attempt.doc.checkoutDestination)
    ) {
      throw new CmsError("Order contact retention is unsupported for this order.", "CONFLICT");
    }
    const policy = orderRetentionFromRecord(
      await tx.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID),
    );
    const status = z.enum(["fulfilled", "refunded"]).safeParse(order.doc.status);
    const paymentStatus = z.enum(["paid", "refunded"]).safeParse(order.doc.paymentStatus);
    if (
      !status.success ||
      !paymentStatus.success ||
      planOrderRetention({
        policy: policy.policy,
        status: status.data,
        paymentStatus: paymentStatus.data,
        statusChangedAt: authorization.statusChangedAt,
        now: Date.now(),
        onHold: authorization.onHold,
      }).action !== "anonymize"
    ) {
      throw new CmsError("Order contact is not eligible for retention redaction.", "CONFLICT");
    }
    const orderRevision = revision.parse(order.doc._revision);
    const attemptRevision = revision.parse(attempt.doc._revision);
    const fields = {
      order: orderFields.filter((field) => hasContact(order.doc[field])),
      attempt: attemptFields.filter((field) => hasContact(attempt.doc[field])),
    };
    const token = createHash("sha256")
      .update(
        JSON.stringify([
          subject,
          policy.version,
          authorization.statusChangedAt,
          order.doc,
          attempt.doc,
        ]),
      )
      .digest("hex");
    if (!previewToken) {
      return { fields, previewToken: token };
    }
    if (previewToken !== token) {
      throw new CmsError("Order contact changed. Preview again.", "CONFLICT");
    }
    if (fields.order.length) {
      await commitDocument(
        orderCollection.name,
        subject.orderId,
        {
          ...order.doc,
          customerEmail: "",
          customerNote: "",
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-order-contact-retention",
          expectedRevision: orderRevision,
          expectedPendingVersion: 0,
          summary: `Redact checkout contact for request ${subject.requestId}.`,
        },
      );
    }
    if (fields.attempt.length) {
      await commitDocument(
        checkoutAttemptCollection.name,
        subject.orderId,
        {
          ...attempt.doc,
          customerEmail: "",
          customerNote: "",
          shippingDestination: {},
          shippingStreet: {},
          billingCountry: "",
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-order-contact-retention",
          expectedRevision: attemptRevision,
          expectedPendingVersion: 0,
          summary: `Redact checkout contact for request ${subject.requestId}.`,
        },
      );
    }
    return { fields };
  });
}

/** Preview current checkout contact fields eligible for policy-based redaction. */
export async function previewOrderContactRetention(
  input: OrderContactRetentionSubject,
  authorize: OrderContactRetentionAuthorization,
) {
  const result = await processContact(input, authorize);
  if (!result.previewToken) {
    throw new CmsError("Order contact preview is unavailable.", "INTERNAL");
  }
  return { fields: result.fields, previewToken: result.previewToken };
}

/** Redact the previewed current checkout contact fields after fresh host authorization. */
export function redactOrderContactForRetention(
  input: OrderContactRetentionSubject & { previewToken: string },
  authorize: OrderContactRetentionAuthorization,
) {
  const { previewToken, ...subject } = input;
  z.hash("sha256").parse(previewToken);
  return processContact(subject, authorize, previewToken);
}

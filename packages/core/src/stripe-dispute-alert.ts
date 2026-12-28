import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  stripeOrderDisputeCollection,
} from "./collections/index.ts";
import { safeOrderNumber } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import type { TanCommerceOptions } from "./types.ts";

export const stripeDisputeAlertEvent = "tancommerce.stripe-dispute.observed";

const observation = z.object({
  disputeId: z.string().regex(/^du_[a-zA-Z0-9]+$/),
  orderId: z.string().min(1).optional(),
  marketplaceId: z.string().min(1).max(256).optional(),
  subscriptionId: z
    .string()
    .regex(/^sub_[a-zA-Z0-9]+$/)
    .optional(),
  invoiceId: z
    .string()
    .regex(/^in_[a-zA-Z0-9]+$/)
    .optional(),
  invoiceKind: z.enum(["signup", "renewal"]).default("renewal"),
  stripeAccountId: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  livemode: z.boolean(),
  status: z.string().regex(/^[a-z_]+$/),
  evidenceDueAt: z.iso.datetime().optional(),
});

export function stripeDisputeAlertHandler(
  storeId: string,
  options: NonNullable<TanCommerceOptions["stripeDisputeAlert"]>,
) {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return defineEventHandler({
    id: `tancommerce.stripe-dispute-alert-${suffix}`,
    on: stripeDisputeAlertEvent,
    collection: stripeOrderDisputeCollection.name,
    maxAttempts: 10,
    async run({ event }) {
      if (!event.documentId) {
        return;
      }
      const storage = await getCheckoutStorage();
      const row = await storage.getDocument(stripeOrderDisputeCollection.name, event.documentId);
      const parsed = observation.safeParse(row?.doc);
      if (!row || row.deletedAt || !parsed.success) {
        return;
      }
      const {
        orderId,
        marketplaceId,
        disputeId,
        evidenceDueAt,
        status,
        subscriptionId,
        invoiceId,
        invoiceKind,
        stripeAccountId,
        livemode,
      } = parsed.data;
      let subjectTarget: string;
      let paymentReference: string;
      let resolve: () => ReadonlyArray<string> | Promise<ReadonlyArray<string>> | undefined;
      if (orderId && !subscriptionId && !invoiceId) {
        const order = await storage.getDocument(orderCollection.name, orderId);
        if (!order || order.deletedAt || typeof order.doc.checkoutAttemptId !== "string") {
          return;
        }
        const attempt = await storage.getDocument(
          checkoutAttemptCollection.name,
          order.doc.checkoutAttemptId,
        );
        if (!attempt || attempt.deletedAt || attempt.doc.storeId !== storeId) {
          return;
        }
        const number = safeOrderNumber(order.doc.orderNumber, orderId);
        subjectTarget = marketplaceId ? `marketplace order ${number}` : `order ${number}`;
        paymentReference = `Order ${number}.`;
        resolve = marketplaceId
          ? () =>
              options.resolveMarketplaceRecipients?.({
                storeId,
                marketplaceId,
                stripeAccountId,
                livemode,
                orderId,
              })
          : () => options.resolveRecipients?.({ storeId, orderId });
      } else if (!orderId && subscriptionId && invoiceId) {
        subjectTarget = invoiceKind === "signup" ? "subscription signup" : "subscription renewal";
        paymentReference = `Stripe invoice ${invoiceId} for subscription ${subscriptionId}.`;
        const resolveInvoiceRecipients =
          invoiceKind === "signup"
            ? options.resolveSignupRecipients
            : options.resolveRenewalRecipients;
        resolve = () =>
          resolveInvoiceRecipients?.({ stripeAccountId, livemode, subscriptionId, invoiceId });
      } else {
        return;
      }

      let recipients: Set<string>;
      try {
        recipients = new Set(z.array(z.email().max(254)).parse((await resolve()) ?? []));
      } catch {
        throw new Error("Stripe dispute recipient resolution failed.");
      }
      if (recipients.size === 0) {
        return;
      }
      const adapter = getMailAdapter();
      if (adapter === noopMailAdapter) {
        throw new Error("Stripe dispute mail adapter is unavailable.");
      }
      const needsResponse = status === "needs_response" || status === "warning_needs_response";
      const deadline =
        needsResponse && evidenceDueAt ? `Evidence is due by ${evidenceDueAt} (UTC). ` : "";
      const outcome =
        new Map([
          ["won", "Stripe resolved the dispute in your favor."],
          ["lost", "Stripe resolved the dispute in the customer's favor."],
          ["warning_closed", "Stripe closed the dispute inquiry."],
        ]).get(status) ?? `Stripe reported a dispute with status ${status.replaceAll("_", " ")}.`;
      const transferNotice =
        marketplaceId && status === "lost" ? " Review any seller transfers separately." : "";
      const text = `${outcome} ${paymentReference} ${deadline}Review dispute ${disputeId} in your Stripe Dashboard.${transferNotice}`;
      try {
        for (const to of recipients) {
          const key = createHash("sha256")
            .update(JSON.stringify([event.documentId, to]))
            .digest("hex");
          await adapter.send({
            to,
            subject: `Stripe dispute on ${subjectTarget}`,
            text,
            idempotencyKey: `tancommerce-stripe-dispute-${key}`,
          });
        }
      } catch {
        throw new Error("Stripe dispute email delivery failed.");
      }
    },
  });
}

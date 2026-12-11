import { recordAdminAudit } from "@tanstack/cms-core/server";
import { z } from "zod";
import { retryFulfillment } from "./checkout-settlement.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { retryRecordedStripeEvent } from "./stripe-webhook.ts";

const pageSize = 25;
const diagnostic = z.object({
  diagnosticCode: z.enum(["missing_evidence", "payment_mismatch"]),
  observedAmount: z.int().nullable(),
  observedCurrency: z.string().nullable(),
});
const nullableText = (value: unknown) => (typeof value === "string" && value ? value : null);

export async function listCheckoutRecovery(kind: "payment" | "fulfillment", cursor?: string) {
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [kind === "payment" ? "payment_confirmation" : "order"],
    where: cursor ? [{ field: "id", op: "gt", value: cursor }] : [],
    sort: { field: "id", dir: "asc" },
    limit: pageSize + 1,
  });
  const rows = page.items.slice(0, pageSize);
  const nextCursor = page.items.length > pageSize ? (rows.at(-1)?.id ?? null) : null;
  if (kind === "fulfillment") {
    return {
      nextCursor,
      items: rows.map(({ id, doc }) => ({
        orderId: id,
        checkoutId: doc.checkoutAttemptId,
        paymentStatus: doc.paymentStatus,
        fulfillmentStatus: doc.fulfillmentStatus,
        stripePaymentIntentId: doc.stripePaymentIntentId,
        amount: doc.amount,
        currency: doc.currency,
      })),
    };
  }
  const attempts = await storage.getDocuments("checkout_attempt", [
    ...new Set(rows.map(({ doc }) => z.string().parse(doc.checkoutAttemptId))),
  ]);
  const quotes = new Map(
    attempts.map(({ id, doc }) => [
      id,
      z.object({ payableAmount: z.int(), currency: z.string() }).safeParse(doc.quote),
    ]),
  );
  return {
    nextCursor,
    items: rows.map(({ id, doc }) => {
      const checkoutId = z.string().parse(doc.checkoutAttemptId);
      const quote = quotes.get(checkoutId);
      const details = diagnostic.safeParse(doc.diagnostic);
      return {
        confirmationId: id,
        checkoutId,
        processingState: doc.processingState,
        outcome: doc.outcome,
        stripeAccountId: doc.stripeAccountId,
        stripeEventId: doc.stripeEventId,
        stripeSessionId: nullableText(doc.stripeSessionId),
        stripePaymentIntentId: nullableText(doc.stripePaymentIntentId),
        diagnosticCode: details.data?.diagnosticCode ?? null,
        expectedAmount: quote?.data?.payableAmount ?? null,
        expectedCurrency: quote?.data?.currency ?? null,
        observedAmount: details.data?.observedAmount ?? null,
        observedCurrency: details.data?.observedCurrency ?? null,
      };
    }),
  };
}

async function audit<T extends string>(
  actor: string,
  action: string,
  target: string,
  run: () => Promise<T>,
) {
  let outcome = "error";
  try {
    const result = await run();
    outcome = result;
    return result;
  } finally {
    await recordAdminAudit({ actor, action: `${action}.${outcome}`, target });
  }
}

export async function retryPaymentConfirmation(confirmationId: string, actor: string) {
  const processingState = await audit(
    actor,
    "tancommerce.retry-payment",
    `payment_confirmation:${confirmationId}`,
    () => retryRecordedStripeEvent(confirmationId),
  );
  return { confirmationId, processingState };
}

export async function retryOrderFulfillment(orderId: string, actor: string) {
  const fulfillmentStatus = await audit(
    actor,
    "tancommerce.retry-fulfillment",
    `order:${orderId}`,
    () => retryFulfillment(orderId),
  );
  return { orderId, fulfillmentStatus };
}

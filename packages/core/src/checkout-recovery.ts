import { CmsError } from "@tanstack/cms-core";
import { recordAdminAudit } from "@tanstack/cms-core/server";
import { z } from "zod";
import { retryFulfillment } from "./checkout-settlement.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { retryRecordedStripeEvent } from "./stripe-webhook.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import type { RecoveryGuard } from "./recovery-guard.ts";

const pageSize = 25;
const diagnostic = z.object({
  diagnosticCode: z.enum(["missing_evidence", "payment_mismatch"]),
  observedAmount: z.int().nullable(),
  observedCurrency: z.string().nullable(),
});
const nullableText = (value: unknown) => (typeof value === "string" && value ? value : null);

export async function listCheckoutRecovery(
  kind: "payment" | "fulfillment",
  cursor?: string,
  nonMarketplaceOnly = false,
) {
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [kind === "payment" ? "payment_confirmation" : "order"],
    where: cursor ? [{ field: "id", op: "gt", value: cursor }] : [],
    sort: { field: "id", dir: "asc" },
    limit: pageSize + 1,
  });
  const scanned = page.items.slice(0, pageSize);
  const attempts = await storage.getDocuments("checkout_attempt", [
    ...new Set(scanned.map(({ doc }) => z.string().parse(doc.checkoutAttemptId))),
  ]);
  const attemptMap = new Map(attempts.filter((row) => !row.deletedAt).map((row) => [row.id, row]));
  const rows = nonMarketplaceOnly
    ? scanned.filter(({ doc }) => {
        const attempt = attemptMap.get(z.string().parse(doc.checkoutAttemptId));
        return attempt && !hasMarketplaceState(attempt.doc);
      })
    : scanned;
  const nextCursor =
    rows.length === scanned.length && page.items.length > pageSize
      ? (rows.at(-1)?.id ?? null)
      : null;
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

/** Recheck the selected target when store-wide marketplace authorization was not granted. */
export async function assertNonMarketplaceRecoveryTarget(
  kind: "payment" | "fulfillment",
  id: string,
) {
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(kind === "payment" ? "payment_confirmation" : "order", id);
  const checkoutId = z.string().min(1).safeParse(row?.doc.checkoutAttemptId);
  if (!row || row.deletedAt || !checkoutId.success) {
    throw new CmsError("Recovery target not found.", "NOT_FOUND");
  }
  const attempt = await storage.getDocument("checkout_attempt", checkoutId.data);
  if (!attempt || attempt.deletedAt || hasMarketplaceState(attempt.doc)) {
    throw new CmsError("Recovery target not found.", "NOT_FOUND");
  }
}

/** Read one host-selected marketplace target and recheck its grant under checkout locks. */
export async function readScopedMarketplaceRecoveryTarget(
  kind: "payment" | "fulfillment",
  targetId: string,
  guard: RecoveryGuard,
) {
  const storage = await getCheckoutStorage();
  const collection = kind === "payment" ? "payment_confirmation" : "order";
  const initial = await storage.getDocument(collection, targetId);
  const checkout = z.string().min(1).safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !checkout.success) {
    return null;
  }
  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument("checkout_attempt", checkout.data);
    const row = await tx.getDocument(collection, targetId);
    if (
      !attempt ||
      attempt.deletedAt ||
      !hasMarketplaceState(attempt.doc) ||
      !row ||
      row.deletedAt ||
      row.doc.checkoutAttemptId !== checkout.data
    ) {
      return null;
    }
    let allowed: boolean;
    try {
      allowed = (await guard(tx, checkout.data)) === true;
    } catch {
      throw new CmsError("Marketplace recovery authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      return null;
    }
    const doc = row.doc;
    if (kind === "fulfillment") {
      return {
        orderId: targetId,
        checkoutId: checkout.data,
        paymentStatus: doc.paymentStatus,
        fulfillmentStatus: doc.fulfillmentStatus,
        amount: doc.amount,
        currency: doc.currency,
      };
    }
    const quote = z
      .object({ payableAmount: z.int(), currency: z.string() })
      .safeParse(attempt.doc.quote);
    const details = diagnostic.safeParse(doc.diagnostic);
    return {
      confirmationId: targetId,
      checkoutId: checkout.data,
      processingState: doc.processingState,
      outcome: doc.outcome,
      diagnosticCode: details.data?.diagnosticCode ?? null,
      expectedAmount: quote.data?.payableAmount ?? null,
      expectedCurrency: quote.data?.currency ?? null,
      observedAmount: details.data?.observedAmount ?? null,
      observedCurrency: details.data?.observedCurrency ?? null,
    };
  });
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

export async function retryPaymentConfirmation(
  confirmationId: string,
  actor: string,
  guard?: RecoveryGuard,
) {
  const processingState = await audit(
    actor,
    "tancommerce.retry-payment",
    `payment_confirmation:${confirmationId}`,
    () => retryRecordedStripeEvent(confirmationId, guard),
  );
  return { confirmationId, processingState };
}

export async function retryOrderFulfillment(orderId: string, actor: string, guard?: RecoveryGuard) {
  const fulfillmentStatus = await audit(
    actor,
    "tancommerce.retry-fulfillment",
    `order:${orderId}`,
    () => retryFulfillment(orderId, guard),
  );
  return { orderId, fulfillmentStatus };
}

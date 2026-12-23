import { createHash, randomBytes } from "node:crypto";
import { CmsError, defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  checkoutAttemptCollection,
  orderCollection,
  productCollection,
  productReviewRequestCollection,
  productVariantCollection,
  reviewCollection,
  storeSettingsCollection,
} from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import {
  productReviewsEnabledFromDocument,
  storeProductReviewSettingsFromRecord,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
} from "./review-settings.ts";
import type { ProductReviewRequestOptions } from "./types.ts";

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
type ReviewRequestStatus =
  | "queued"
  | "sending"
  | "sent"
  | "cancelled"
  | "completed"
  | "skipped"
  | "failed";
type StoredReviewRequest = {
  id: string;
  deletedAt?: unknown;
  doc: unknown;
};
type StoredOrder = {
  id: string;
  deletedAt?: unknown;
  doc: {
    _revision?: unknown;
    published?: unknown;
    status?: unknown;
    paymentStatus?: unknown;
    checkoutAttemptId?: unknown;
    items?: unknown;
    customerEmail?: unknown;
    orderNumber?: unknown;
  };
};

const requestDocSchema = z.object({
  storeId: z.string().min(1),
  orderId: z.string().min(1),
  token: z.string().min(40).max(100),
  dueAt: z.number().int().nonnegative(),
  nextAttemptAt: z.number().int().nonnegative().nullish(),
  leaseUntil: z.number().int().nonnegative().nullish(),
  attempts: z.number().int().nonnegative(),
  status: z.enum(["queued", "sending", "sent", "cancelled", "completed", "skipped", "failed"]),
  sentAt: z.number().int().nonnegative().nullish(),
});
const storedRequestDocSchema = requestDocSchema.extend({ published: z.boolean().optional() });
type ReviewRequestDocument = z.infer<typeof storedRequestDocSchema> & { _revision?: number };

const orderItemsSchema = z.array(z.object({ variantId: z.string().min(1) }).passthrough()).max(500);
const reviewStatusSchema = z.enum(["pending", "approved", "rejected", "spam"]);
const requestContext = systemContext("manage private customer product review requests");

function requestId(storeId: string, orderId: string) {
  return `review-request-${createHash("sha256")
    .update(JSON.stringify([storeId, orderId]))
    .digest("hex")}`;
}

function orderReviewId(storeId: string, orderId: string, productId: string, variantId: string) {
  return `review-${createHash("sha256")
    .update(JSON.stringify(["order-review-v1", storeId, orderId, productId, variantId]))
    .digest("hex")}`;
}

function parseRequest(value: unknown) {
  const result = requestDocSchema.safeParse(value);
  if (!result.success) {
    throw new CmsError("The review request is unavailable.", "CONFLICT");
  }
  return result.data;
}

function revisionOf(value: { doc: unknown } | null) {
  const document = z
    .object({ _revision: z.unknown().optional() })
    .passthrough()
    .safeParse(value?.doc);
  const result = z
    .number()
    .int()
    .nonnegative()
    .safeParse(document.success ? document.data._revision : undefined);
  return result.success ? result.data : 0;
}

async function readSettings(transaction: Pick<StorageOps, "getDocument">) {
  const record = await transaction.getDocument(
    storeSettingsCollection.name,
    STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  );
  return storeProductReviewSettingsFromRecord(record);
}

function hasPartialRefund(order: StoredOrder["doc"]) {
  return order.status === "partially_refunded" || order.paymentStatus === "partially_refunded";
}

type ReviewableItem = {
  productId: string;
  variantId: string;
  title: string;
  sku: string;
  reviewId: string;
  rating?: number;
  body?: string;
  reviewStatus?: "pending" | "approved";
};

async function reviewableItems(
  transaction: Pick<StorageOps, "getDocument">,
  storeId: string,
  orderId: string,
  order: StoredOrder,
): Promise<Array<ReviewableItem>> {
  if (
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.status !== "fulfilled" ||
    (order.doc.paymentStatus !== "paid" && order.doc.paymentStatus !== "no_payment_required")
  ) {
    return [];
  }
  const lines = orderItemsSchema.safeParse(order.doc.items);
  if (!lines.success) {
    return [];
  }
  const seen = new Set<string>();
  const items: Array<ReviewableItem> = [];
  for (const line of lines.data) {
    const variant = await transaction.getDocument(productVariantCollection.name, line.variantId);
    if (
      !variant ||
      variant.deletedAt ||
      variant.doc.published !== true ||
      variant.doc.isActive === false
    ) {
      continue;
    }
    const productId = z.string().min(1).safeParse(variant.doc.product);
    if (!productId.success) {
      continue;
    }
    const product = await transaction.getDocument(productCollection.name, productId.data);
    if (
      !product ||
      product.deletedAt ||
      product.doc.published !== true ||
      !productReviewsEnabledFromDocument(product.doc)
    ) {
      continue;
    }
    const title = z.string().trim().min(1).max(500).safeParse(product.doc.title);
    const sku = z.string().trim().min(1).max(200).safeParse(variant.doc.sku);
    if (!title.success || !sku.success) {
      continue;
    }
    const uniqueKey = `${productId.data}\u0000${line.variantId}`;
    if (seen.has(uniqueKey)) {
      continue;
    }
    seen.add(uniqueKey);
    const id = orderReviewId(storeId, orderId, productId.data, line.variantId);
    const existing = await transaction.getDocument(reviewCollection.name, id);
    const review = existing && !existing.deletedAt ? existing.doc : null;
    const status = reviewStatusSchema.safeParse(review?.status);
    if (status.success && (status.data === "rejected" || status.data === "spam")) {
      continue;
    }
    const rating = z.number().int().min(1).max(5).safeParse(review?.rating);
    const body = z.string().max(10_000).safeParse(review?.body);
    items.push({
      productId: productId.data,
      variantId: line.variantId,
      title: title.data,
      sku: sku.data,
      reviewId: id,
      ...(rating.success ? { rating: rating.data } : null),
      ...(body.success && body.data ? { body: body.data } : null),
      ...(status.success && (status.data === "pending" || status.data === "approved")
        ? { reviewStatus: status.data }
        : null),
    });
  }
  return items;
}

async function writeRequest(
  transaction: Transaction,
  id: string,
  record: StoredReviewRequest | null,
  doc: ReviewRequestDocument,
) {
  const normalized = { ...doc };
  for (const key of ["nextAttemptAt", "leaseUntil", "sentAt"] as const) {
    if (normalized[key] === null || normalized[key] === undefined) {
      delete normalized[key];
    }
  }
  await commitDocument(productReviewRequestCollection.name, id, normalized, {
    actor: "tancommerce-review-request",
    ctx: requestContext,
    expectedRevision: revisionOf(record),
    expectedPendingVersion: 0,
  });
}

/** Queue one delayed review email after the order enters the completed state. */
export async function scheduleProductReviewRequest(
  storeId: string,
  orderId: string,
  now = Date.now(),
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Review request scheduling requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productReviewRequestCollection.name);
    const [order, attempt] = await Promise.all([
      transaction.getDocument(orderCollection.name, orderId),
      transaction.getDocument(checkoutAttemptCollection.name, orderId),
    ]);
    if (
      !order ||
      order.deletedAt ||
      !attempt ||
      attempt.deletedAt ||
      attempt.doc.storeId !== storeId
    ) {
      return { status: "ineligible" as const };
    }
    if (hasPartialRefund(order.doc)) {
      return { status: "unsupported_partial_refund" as const };
    }
    if (order.doc.status !== "fulfilled" || order.doc.checkoutAttemptId !== orderId) {
      return { status: "ineligible" as const };
    }
    if (hasMarketplaceState(attempt.doc)) {
      return { status: "unsupported_marketplace_order" as const };
    }
    const settings = await readSettings(transaction);
    if (!settings.enabled || !settings.reviewRequestsEnabled || !settings.ratingsEnabled) {
      return { status: "disabled" as const };
    }
    if (!z.email().max(254).safeParse(order.doc.customerEmail).success) {
      return { status: "missing_email" as const };
    }
    const items = await reviewableItems(transaction, storeId, orderId, order);
    if (!items.some((item) => item.reviewStatus === undefined)) {
      return { status: "nothing_to_review" as const };
    }

    const id = requestId(storeId, orderId);
    const existing = await transaction.getDocument(productReviewRequestCollection.name, id);
    if (existing && !existing.deletedAt) {
      const previous = parseRequest(existing.doc);
      if (["queued", "sending", "sent", "completed", "skipped"].includes(previous.status)) {
        return { status: "already_scheduled" as const, dueAt: previous.dueAt };
      }
    }
    const dueAt = now + settings.reviewRequestDelayDays * 24 * 60 * 60 * 1000;
    await writeRequest(transaction, id, existing, {
      storeId,
      orderId,
      token: randomBytes(32).toString("base64url"),
      dueAt,
      attempts: 0,
      status: "queued",
      published: false,
    });
    return { status: "scheduled" as const, dueAt };
  });
}

/** Cancel a pending invitation when an order leaves the completed state. */
export async function cancelProductReviewRequest(
  storeId: string,
  orderId: string,
  reason?: "partial_refund",
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Review request cancellation requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(productReviewRequestCollection.name);
    const id = requestId(storeId, orderId);
    const record = await transaction.getDocument(productReviewRequestCollection.name, id);
    if (!record || record.deletedAt) {
      return { status: "not_found" as const };
    }
    const current = parseRequest(record.doc);
    if (current.status !== "queued" && current.status !== "sending") {
      return { status: current.status };
    }
    await writeRequest(transaction, id, record, {
      ...current,
      status: reason ? "skipped" : "cancelled",
      leaseUntil: null,
    });
    return { status: reason ? ("unsupported_partial_refund" as const) : ("cancelled" as const) };
  });
}

function requestOrderStatus(event: CmsEventEnvelope) {
  return z.object({ status: z.string().optional() }).passthrough().safeParse(event.payload).data
    ?.status;
}

async function handleOrderStatusEvent(storeId: string, event: CmsEventEnvelope) {
  const currentPayload = z
    .object({ status: z.string().optional(), paymentStatus: z.string().optional() })
    .passthrough()
    .safeParse(event.payload).data;
  const previousPayload = z
    .object({ status: z.string().optional(), paymentStatus: z.string().optional() })
    .passthrough()
    .safeParse(event.previous).data;
  const current = currentPayload?.status;
  const previous = previousPayload?.status;
  const paid =
    currentPayload?.paymentStatus === "paid" ||
    currentPayload?.paymentStatus === "no_payment_required";
  const previouslyPaid =
    previousPayload?.paymentStatus === "paid" ||
    previousPayload?.paymentStatus === "no_payment_required";
  if (!event.documentId) {
    return;
  }
  if (current === "partially_refunded" || currentPayload?.paymentStatus === "partially_refunded") {
    await cancelProductReviewRequest(storeId, event.documentId, "partial_refund");
  } else if (current === "fulfilled" && (previous !== "fulfilled" || (paid && !previouslyPaid))) {
    await scheduleProductReviewRequest(storeId, event.documentId);
  } else if (current === "fulfilled" && previous === "fulfilled" && previouslyPaid && !paid) {
    await cancelProductReviewRequest(storeId, event.documentId);
  } else if (previous === "fulfilled" && current !== "fulfilled") {
    await cancelProductReviewRequest(storeId, event.documentId);
  }
}

function secureReviewUrl(value: string) {
  try {
    const url = new URL(value);
    const localHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !localHttp) || url.username || url.password) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

async function claimRequest(storeId: string, id: string, now: number) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Review request delivery requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productReviewRequestCollection.name);
    const record = await transaction.getDocument(productReviewRequestCollection.name, id);
    if (!record || record.deletedAt) {
      return null;
    }
    const current = parseRequest(record.doc);
    if (
      current.storeId !== storeId ||
      current.status === "completed" ||
      current.status === "skipped" ||
      current.status === "cancelled" ||
      current.status === "sent" ||
      current.status === "failed"
    ) {
      return null;
    }
    if (
      current.status === "queued" &&
      (current.dueAt > now || (current.nextAttemptAt ?? 0) > now)
    ) {
      return null;
    }
    if (current.status === "sending" && (current.leaseUntil ?? 0) > now) {
      return null;
    }
    const claimed = {
      ...current,
      status: "sending" as const,
      leaseUntil: now + 5 * 60 * 1000,
      attempts: current.attempts + 1,
    };
    await writeRequest(transaction, id, record, { ...current, ...claimed, published: false });
    return { ...claimed, id };
  });
}

async function finishRequest(
  storeId: string,
  id: string,
  expectedStatus: ReviewRequestStatus,
  patch: Partial<z.infer<typeof requestDocSchema>>,
) {
  const storage = await getCheckoutStorage();
  await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Review request delivery requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productReviewRequestCollection.name);
    const record = await transaction.getDocument(productReviewRequestCollection.name, id);
    if (!record || record.deletedAt) {
      return;
    }
    const current = parseRequest(record.doc);
    if (current.storeId !== storeId || current.status !== expectedStatus) {
      return;
    }
    await writeRequest(transaction, id, record, { ...current, ...patch, published: false });
  });
}

/** Deliver due requests through the configured mail adapter with a stable retry key. */
export async function processDueProductReviewRequests(
  storeId: string,
  options: ProductReviewRequestOptions,
  input: { now?: number; limit?: number } = {},
) {
  const now = input.now ?? Date.now();
  const limit = z.number().int().min(1).max(100).catch(25).parse(input.limit);
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [productReviewRequestCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "status", op: "in", value: ["queued", "sending"], scalar: true },
    ],
    sort: { field: "dueAt", dir: "asc" },
    limit: Math.min(limit * 4, 400),
  });
  const candidates = page.items
    .filter(({ doc }) => {
      const parsed = requestDocSchema.safeParse(doc);
      if (!parsed.success || parsed.data.dueAt > now) {
        return false;
      }
      return parsed.data.status === "queued"
        ? (parsed.data.nextAttemptAt ?? 0) <= now
        : parsed.data.status === "sending" && (parsed.data.leaseUntil ?? 0) <= now;
    })
    .slice(0, limit);
  const results = { sent: 0, cancelled: 0, retried: 0, skipped: 0 };

  for (const candidate of candidates) {
    const claim = await claimRequest(storeId, candidate.id, now);
    if (!claim) {
      results.skipped += 1;
      continue;
    }
    const claimedRequest = await storage.getDocument(productReviewRequestCollection.name, claim.id);
    const order = await storage.getDocument(orderCollection.name, claim.orderId);
    const attempt = await storage.getDocument(checkoutAttemptCollection.name, claim.orderId);
    if (order && !order.deletedAt && hasPartialRefund(order.doc)) {
      await finishRequest(storeId, claim.id, "sending", {
        status: "skipped",
        leaseUntil: undefined,
        nextAttemptAt: undefined,
      });
      results.skipped += 1;
      continue;
    }
    const setting = await storage.getDocument(
      storeSettingsCollection.name,
      STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    );
    const reviewSettings = storeProductReviewSettingsFromRecord(setting);
    const currentItems =
      order && !order.deletedAt
        ? await storage.transaction((tx) => reviewableItems(tx, storeId, claim.orderId, order))
        : [];
    if (
      !claimedRequest ||
      !order ||
      order.deletedAt ||
      !attempt ||
      attempt.deletedAt ||
      attempt.doc.storeId !== storeId ||
      order.doc.checkoutAttemptId !== claim.orderId ||
      hasMarketplaceState(attempt.doc) ||
      !reviewSettings.enabled ||
      !reviewSettings.reviewRequestsEnabled ||
      !reviewSettings.ratingsEnabled ||
      !z.email().max(254).safeParse(order.doc.customerEmail).success ||
      !currentItems.some((item) => item.reviewStatus === undefined)
    ) {
      await finishRequest(storeId, claim.id, "sending", {
        status: "cancelled",
        leaseUntil: undefined,
        nextAttemptAt: undefined,
      });
      results.cancelled += 1;
      continue;
    }
    if (order.doc.status !== "fulfilled") {
      await finishRequest(storeId, claim.id, "sending", {
        status: "cancelled",
        leaseUntil: undefined,
        nextAttemptAt: undefined,
      });
      results.cancelled += 1;
      continue;
    }
    const adapter = getMailAdapter();
    if (adapter === noopMailAdapter) {
      await finishRequest(storeId, claim.id, "sending", {
        status: "queued",
        leaseUntil: undefined,
        nextAttemptAt: now + 60 * 60 * 1000,
        attempts: Math.max(0, claim.attempts - 1),
      });
      results.retried += 1;
      continue;
    }
    let reviewUrl: string | null = null;
    try {
      const candidate = new URL(options.urlForToken(claim.token, storeId));
      if (candidate.hash === `#${claim.token}`) {
        reviewUrl = secureReviewUrl(candidate.toString());
      }
    } catch {
      reviewUrl = null;
    }
    if (!reviewUrl) {
      await finishRequest(storeId, claim.id, "sending", {
        status: "queued",
        leaseUntil: undefined,
        nextAttemptAt: now + 60 * 60 * 1000,
        attempts: Math.max(0, claim.attempts - 1),
      });
      results.retried += 1;
      continue;
    }
    try {
      await adapter.send({
        to: z.email().max(254).parse(order.doc.customerEmail),
        subject: "Review your recent purchase",
        text: `You can review the eligible products from order ${String(order.doc.orderNumber ?? claim.orderId)} here:\n\n${reviewUrl}`,
        idempotencyKey: `tancommerce-review-request-${claim.id}`,
      });
      await finishRequest(storeId, claim.id, "sending", {
        status: "sent",
        sentAt: now,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
      });
      results.sent += 1;
    } catch {
      const exhausted = claim.attempts >= 10;
      const backoff = Math.min(60 * 60 * 1000, 1000 * 2 ** Math.min(claim.attempts, 12));
      await finishRequest(storeId, claim.id, "sending", {
        status: exhausted ? "failed" : "queued",
        leaseUntil: undefined,
        nextAttemptAt: exhausted ? undefined : now + backoff,
      });
      if (exhausted) {
        results.cancelled += 1;
      } else {
        results.retried += 1;
      }
    }
  }
  return results;
}

async function findByToken(
  transaction: Pick<StorageOps, "queryDocuments">,
  storeId: string,
  token: string,
) {
  const page = await transaction.queryDocuments({
    collections: [productReviewRequestCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "token", value: token, scalar: true },
    ],
    limit: 2,
  });
  return page.items.length === 1 ? page.items[0] : null;
}

async function loadOrderPage(
  transaction: Transaction,
  storeId: string,
  record: StoredReviewRequest,
) {
  const request = parseRequest(record.doc);
  const order = await transaction.getDocument(orderCollection.name, request.orderId);
  const attempt = await transaction.getDocument(checkoutAttemptCollection.name, request.orderId);
  const settings = await readSettings(transaction);
  if (order && !order.deletedAt && hasPartialRefund(order.doc)) {
    return { status: "unsupported_partial_refund" as const, items: [] as Array<ReviewableItem> };
  }
  if (
    request.storeId !== storeId ||
    request.status === "cancelled" ||
    request.status === "skipped" ||
    request.status === "failed" ||
    !settings.enabled ||
    !settings.reviewRequestsEnabled ||
    !settings.ratingsEnabled ||
    !order ||
    order.deletedAt ||
    order.doc.status !== "fulfilled" ||
    !attempt ||
    attempt.deletedAt ||
    attempt.doc.storeId !== storeId ||
    order.doc.checkoutAttemptId !== request.orderId ||
    hasMarketplaceState(attempt.doc)
  ) {
    return { status: "unavailable" as const, items: [] as Array<ReviewableItem> };
  }
  const items = await reviewableItems(transaction, storeId, request.orderId, order);
  if (items.length === 0) {
    return { status: "complete" as const, items };
  }
  return { status: "ready" as const, items };
}

/** Read a guest-safe review page scoped to the purchase represented by its bearer token. */
export async function readProductReviewRequest(storeId: string, token: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const record = await findByToken(transaction, storeId, token);
    if (!record || record.deletedAt) {
      return { status: "unavailable" as const, items: [] };
    }
    const page = await loadOrderPage(transaction, storeId, record);
    if (page.status !== "ready") {
      return { status: page.status, items: [] };
    }
    return {
      status: "ready" as const,
      items: page.items.map(({ productId, variantId, title, sku, rating, body, reviewStatus }) => ({
        productId,
        variantId,
        title,
        sku,
        ...(rating !== undefined ? { rating } : null),
        ...(body !== undefined ? { body } : null),
        ...(reviewStatus ? { submitted: true } : null),
      })),
    };
  });
}

/** Submit or update selected order reviews while the bearer link and order remain eligible. */
export async function submitProductReviewRequest(
  storeId: string,
  token: string,
  rows: Array<{ variantId: string; rating: number; body?: string }>,
  finishRemaining = false,
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Order review submission requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productReviewRequestCollection.name);
    await transaction.lockCollection(reviewCollection.name);
    const record = await findByToken(transaction, storeId, token);
    if (!record || record.deletedAt) {
      throw new CmsError("The review request is unavailable.", "NOT_FOUND");
    }
    const request = parseRequest(record.doc);
    const page = await loadOrderPage(transaction, storeId, record);
    if (page.status === "unsupported_partial_refund") {
      throw new CmsError(
        "This partially refunded order cannot be reviewed because TanCommerce cannot identify refunded order lines.",
        "CONFLICT",
      );
    }
    if (page.status !== "ready") {
      throw new CmsError("This review link is no longer available.", "CONFLICT");
    }
    if (rows.length === 0 && !finishRemaining) {
      throw new CmsError("Select a product or skip the remaining products.", "BAD_REQUEST");
    }
    const byVariant = new Map(page.items.map((item) => [item.variantId, item]));
    const seen = new Set<string>();
    for (const row of rows) {
      const item = byVariant.get(row.variantId);
      if (!item || seen.has(row.variantId)) {
        throw new CmsError("One or more selected products are no longer reviewable.", "CONFLICT");
      }
      seen.add(row.variantId);
      const previous = await transaction.getDocument(reviewCollection.name, item.reviewId);
      const previousStatus = reviewStatusSchema.safeParse(previous?.doc.status);
      const status =
        previousStatus.success && previousStatus.data === "approved" ? "approved" : "pending";
      await commitDocument(
        reviewCollection.name,
        item.reviewId,
        {
          product: item.productId,
          variantId: item.variantId,
          orderId: request.orderId,
          ...(row.body?.trim() ? { body: row.body.trim() } : null),
          rating: row.rating,
          status,
          verifiedBuyer: true,
          submittedAt: new Date().toISOString(),
          authorKey: `order-review:${request.orderId}`,
          published: status === "approved",
        },
        {
          actor: "tancommerce-order-review",
          ctx: requestContext,
          expectedRevision: revisionOf(previous),
          expectedPendingVersion: 0,
        },
      );
    }
    const refreshed = await loadOrderPage(transaction, storeId, record);
    const remaining =
      refreshed.status === "ready" &&
      refreshed.items.some((item) => item.reviewStatus === undefined);
    if (finishRemaining || !remaining) {
      await writeRequest(transaction, record.id, record, {
        ...request,
        status: remaining ? "skipped" : "completed",
        published: false,
      });
    }
    return {
      status: remaining && !finishRemaining ? ("submitted" as const) : ("complete" as const),
      submitted: rows.length,
    };
  });
}

export function productReviewRequestEventHandlers(
  storeId: string,
  options: ProductReviewRequestOptions,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.review-request-order-update-${suffix}`,
      on: "document.updated",
      collection: orderCollection.name,
      where: (event) =>
        event.changedFields?.some((field) => field === "status" || field === "paymentStatus") ??
        false,
      maxAttempts: 10,
      async run({ event }) {
        await handleOrderStatusEvent(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.review-request-order-created-${suffix}`,
      on: "document.created",
      collection: orderCollection.name,
      where: (event) => requestOrderStatus(event) === "fulfilled",
      maxAttempts: 10,
      async run({ event }) {
        if (event.documentId) {
          await scheduleProductReviewRequest(storeId, event.documentId);
        }
      },
    }),
    defineEventHandler({
      id: `tancommerce.review-request-order-deleted-${suffix}`,
      on: "document.deleted",
      collection: orderCollection.name,
      async run({ event }) {
        if (event.documentId) {
          await cancelProductReviewRequest(storeId, event.documentId);
        }
      },
    }),
    defineEventHandler({
      id: `tancommerce.review-request-delivery-${suffix}`,
      on: "cron",
      schedule: "*/5 * * * *",
      maxAttempts: 10,
      async run() {
        await processDueProductReviewRequests(storeId, options);
      },
    }),
  ];
}

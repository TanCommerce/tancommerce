import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  productCollection,
  reviewCollection,
  storeSettingsCollection,
} from "./collections/index.ts";
import {
  productReviewsEnabledFromDocument,
  storeProductReviewSettingsFromRecord,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
} from "./review-settings.ts";

const context = systemContext("record a shopper product review for staff moderation");
const productIdsSchema = z.array(z.object({ productId: z.string().min(1) }).passthrough());
const orderLifecycleSchema = z
  .object({ status: z.string(), paymentStatus: z.string() })
  .passthrough();
const pageSize = 100;

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];

export type ProductReviewSubmission = {
  productId: string;
  rating?: number;
  title?: string;
  body: string;
};

function reviewId(name: string, productId: string, shopperKey: string) {
  return `review-${createHash("sha256")
    .update(JSON.stringify([name, productId, shopperKey]))
    .digest("hex")}`;
}

function hasReviewableStatus(attempt: unknown, order: unknown) {
  let reservation: ReturnType<typeof readReservation>;
  try {
    reservation = readReservation(attempt);
  } catch {
    return false;
  }
  const lifecycle = orderLifecycleSchema.safeParse(order);
  if (!lifecycle.success) {
    return false;
  }
  if (!new Set(["consumed", "released"]).has(reservation.reservationState)) {
    return false;
  }

  const { status, paymentStatus } = lifecycle.data;
  if (reservation.paymentStatus === "paid") {
    return (
      (paymentStatus === "paid" || paymentStatus === "partially_refunded") &&
      ["paid", "processing", "fulfilled", "partially_refunded"].includes(String(status))
    );
  }
  return (
    reservation.paymentStatus === "no_payment_required" &&
    paymentStatus === "no_payment_required" &&
    ["processing", "paid", "fulfilled"].includes(String(status))
  );
}

async function hasVerifiedPurchase(
  transaction: Transaction,
  shopperKey: string,
  productId: string,
) {
  let offset = 0;
  while (true) {
    const page = await transaction.queryDocuments({
      collections: [checkoutAttemptCollection.name],
      where: [{ field: "cartKey", value: shopperKey, scalar: true }],
      limit: pageSize,
      offset,
    });
    if (page.items.length === 0) {
      return false;
    }
    for (const candidate of page.items) {
      const attempt = await transaction.getDocument(checkoutAttemptCollection.name, candidate.id);
      if (!attempt || attempt.deletedAt || attempt.doc.cartKey !== shopperKey) {
        continue;
      }
      const order = await transaction.getDocument(orderCollection.name, candidate.id);
      if (
        !order ||
        order.deletedAt ||
        order.doc.checkoutAttemptId !== candidate.id ||
        !hasReviewableStatus(attempt.doc, order.doc)
      ) {
        continue;
      }
      const lines = productIdsSchema.safeParse(order.doc.items);
      if (lines.success && lines.data.some((line) => line.productId === productId)) {
        return true;
      }
    }
    if (page.items.length < pageSize) {
      return false;
    }
    offset += page.items.length;
  }
}

/** Store a pending review under the configured purchase-eligibility policy. */
export async function submitProductReview(
  name: string,
  owner: string,
  input: ProductReviewSubmission,
) {
  const storage = await getCheckoutStorage();
  const shopperKey = cartId(name, owner);
  const id = reviewId(name, input.productId, shopperKey);

  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Review submissions require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(storeSettingsCollection.name);
    const product = await transaction.getDocument(productCollection.name, input.productId);
    if (!product || product.deletedAt || product.doc.published !== true) {
      throw new CmsError("The verified purchase review could not be accepted.", "FORBIDDEN");
    }
    const storeReviewSetting = await transaction.getDocument(
      storeSettingsCollection.name,
      STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
    );
    const reviewSettings = storeProductReviewSettingsFromRecord(storeReviewSetting);
    if (!reviewSettings.enabled || !productReviewsEnabledFromDocument(product.doc)) {
      throw new CmsError("The verified purchase review could not be accepted.", "FORBIDDEN");
    }
    if (!reviewSettings.ratingsEnabled && input.rating !== undefined) {
      throw new CmsError("Star ratings are disabled for this store.", "BAD_REQUEST");
    }
    if (
      reviewSettings.ratingsEnabled &&
      reviewSettings.ratingRequired &&
      input.rating === undefined
    ) {
      throw new CmsError("Choose a star rating before submitting your review.", "BAD_REQUEST");
    }
    const verifiedBuyer = await hasVerifiedPurchase(transaction, shopperKey, input.productId);
    if (reviewSettings.verifiedOwnersOnly && !verifiedBuyer) {
      throw new CmsError("Only a verified purchaser can submit a review.", "FORBIDDEN");
    }
    if (await transaction.getDocument(reviewCollection.name, id)) {
      throw new CmsError("A review has already been submitted for this product.", "CONFLICT");
    }

    await commitDocument(
      reviewCollection.name,
      id,
      {
        product: input.productId,
        ...(input.title ? { title: input.title } : null),
        body: input.body,
        ...(input.rating !== undefined ? { rating: input.rating } : null),
        status: "pending",
        verifiedBuyer,
        submittedAt: new Date().toISOString(),
        authorKey: shopperKey,
        published: false,
      },
      {
        actor: "tancommerce-review-submission",
        expectedRevision: 0,
        expectedPendingVersion: 0,
        ctx: context,
      },
    );
    return { id, status: "pending" as const, verifiedBuyer };
  });
}

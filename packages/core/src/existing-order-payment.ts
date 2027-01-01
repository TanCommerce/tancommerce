import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { readReservation } from "./checkout-store.ts";
import { offlineOrderSnapshotSchema } from "./offline-payment.ts";

type StoredRow = Pick<NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>, "id" | "doc"> &
  Partial<Pick<NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>, "deletedAt">>;

const targetOrderSchema = z
  .object({
    checkoutAttemptId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
    offlineStoreKey: z.string().min(1),
    offlinePayment: offlineOrderSnapshotSchema,
    amount: z.int().positive().safe(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    pricingSnapshot: z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      payableAmount: z.int().positive().safe(),
    }),
    customerEmail: z.email().max(254).optional(),
    status: z.literal("on-hold"),
    paymentStatus: z.literal("unpaid"),
    fulfillmentStatus: z.literal("ready"),
    refundLedger: z.unknown().optional(),
    providerPaymentIdentity: z.unknown().optional(),
    providerPaymentKey: z.unknown().optional(),
    stripePaymentIntentId: z.unknown().optional(),
    published: z.literal(false),
  })
  .passthrough();

function empty(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

function reject(): never {
  throw new CmsError("This order is not eligible for payment.", "CONFLICT");
}

/** Verify a stored unpaid order against its original checkout before starting another payment. */
export function readExistingOrderPaymentTarget(
  storeKey: string,
  order: StoredRow,
  attempt: StoredRow,
  options: { allowPaymentAttempt?: boolean } = {},
) {
  const parsedOrder = targetOrderSchema.safeParse(order.doc);
  if (!parsedOrder.success) {
    reject();
  }
  const data = parsedOrder.data;
  if (
    order.deletedAt ||
    attempt.deletedAt ||
    order.id !== attempt.id ||
    attempt.doc.storeId !== storeKey ||
    data.checkoutAttemptId !== order.id ||
    data.offlineStoreKey !== storeKey ||
    data.offlinePayment.method === "cod" ||
    data.amount !== data.offlinePayment.dueAmount ||
    data.currency !== data.offlinePayment.currency ||
    data.pricingSnapshot.payableAmount !== data.amount ||
    data.pricingSnapshot.currency !== data.currency ||
    !empty(data.refundLedger) ||
    !empty(data.providerPaymentIdentity) ||
    !empty(data.providerPaymentKey) ||
    !empty(data.stripePaymentIntentId)
  ) {
    reject();
  }

  const reservation = (() => {
    try {
      return readReservation(attempt.doc);
    } catch {
      return reject();
    }
  })();
  if (
    reservation.reservationState !== "consumed" ||
    reservation.paymentStatus !== "pending" ||
    reservation.quote.payableAmount !== data.amount ||
    reservation.quote.currency !== data.currency ||
    !empty(attempt.doc.releaseReason) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.providerAttempt)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.providerIdentity)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.providerReferenceKey)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.providerSessionKey)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.stripeSessionId)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.stripePaymentIntentId)) ||
    (!options.allowPaymentAttempt && !empty(attempt.doc.stripeIdempotencyKey))
  ) {
    reject();
  }

  const orderEmail = data.customerEmail;
  const attemptEmail = z.email().max(254).safeParse(attempt.doc.customerEmail).data;
  if (orderEmail && attemptEmail && orderEmail !== attemptEmail) {
    reject();
  }
  const customerEmail = orderEmail ?? attemptEmail;
  if (!customerEmail) {
    reject();
  }

  return {
    amount: { amount: data.amount, currency: data.currency },
    customerEmail,
  };
}

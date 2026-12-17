import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { checkoutAttemptCollection, productVariantCollection } from "./collections/index.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import { assertStripeIdentity } from "./payment-provider/stripe-identity.ts";

const collection = checkoutAttemptCollection.name;
const context = systemContext("cancel an owner's unpaid Stripe Checkout");
const mode = z.object({ livemode: z.boolean() });

export async function cancelCheckout(name: string, owner: string, checkoutId: string) {
  const storage = await getCheckoutStorage();
  const key = cartId(name, owner);
  const row = await storage.getDocument(collection, checkoutId);
  if (!row || row.deletedAt || row.doc.cartKey !== key) {
    throw new CmsError("Checkout not found.", "NOT_FOUND");
  }
  const pending = { checkoutId, outcome: "pending" as const };
  const cancelled = { checkoutId, outcome: "cancelled" as const };
  const paid = { checkoutId, outcome: "payment_detected" as const };
  const reservation = readReservation(row.doc);
  if (reservation.paymentStatus === "no_payment_required") {
    return { checkoutId, outcome: "already_completed" as const };
  }
  if (reservation.paymentStatus === "paid") {
    return paid;
  }
  if (row.doc.releaseReason === "shopper_cancellation") {
    return cancelled;
  }

  try {
    assertStripeIdentity(row.doc);
  } catch {
    return pending;
  }

  const id = row.doc.stripeSessionId;
  const expected = mode.safeParse(row.doc.stripeSessionOptions);
  if (
    typeof id !== "string" ||
    !id ||
    !expected.success ||
    reservation.quote.payableAmount === undefined
  ) {
    return pending;
  }

  try {
    const stripe = createStripeCheckoutClient();
    if (
      stripe.livemode !== expected.data.livemode ||
      (await stripe.accountId()) !== row.doc.stripeAccountId
    ) {
      return pending;
    }
    const matches = (session: Awaited<ReturnType<typeof stripe.retrieveSession>>) =>
      session.id === id &&
      session.livemode === stripe.livemode &&
      session.mode === "payment" &&
      session.amount_total === reservation.quote.payableAmount &&
      session.currency?.toUpperCase() === reservation.quote.currency;
    let session = await stripe.retrieveSession(id);
    if (!matches(session)) {
      return pending;
    }
    if (session.payment_status === "paid") {
      return paid;
    }
    if (session.status === "open") {
      try {
        session = await stripe.expireSession(id);
      } catch {
        session = await stripe.retrieveSession(id);
      }
    }
    if (!matches(session)) {
      return pending;
    }
    if (session.payment_status === "paid") {
      return paid;
    }
    if (session.status !== "expired" || session.payment_status !== "unpaid") {
      return pending;
    }
    const intentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id;
    if (intentId) {
      const intent = await stripe.retrievePaymentIntent(intentId);
      if (intent.id !== intentId || intent.livemode !== stripe.livemode) {
        return pending;
      }
      if (intent.status === "succeeded" || intent.amount_received > 0) {
        return paid;
      }
      if (intent.status !== "canceled") {
        return pending;
      }
    }
  } catch {
    return pending;
  }

  return storage.transaction(async (tx) => {
    const current = await tx.getDocument(collection, checkoutId);
    if (
      !current ||
      current.deletedAt ||
      current.doc.cartKey !== key ||
      current.doc.stripeSessionId !== id ||
      current.doc.stripeAccountId !== row.doc.stripeAccountId
    ) {
      return pending;
    }
    try {
      assertStripeIdentity(current.doc);
    } catch {
      return pending;
    }
    const hold = readReservation(current.doc);
    if (hold.paymentStatus === "paid") {
      return paid;
    }
    if (current.doc.releaseReason === "shopper_cancellation") {
      return cancelled;
    }
    await tx.getDocuments(
      productVariantCollection.name,
      hold.quote.items.map(({ variantId }) => variantId),
    );
    await commitDocument(
      collection,
      checkoutId,
      {
        ...current.doc,
        reservationState: "released",
        paymentStatus: hold.paymentStatus === "failed" ? "failed" : "expired",
        releaseReason: "shopper_cancellation",
        completedEffects: ["payment", "reservation"],
      },
      {
        ctx: context,
        actor: "tancommerce-checkout",
        expectedRevision: z.int().positive().parse(current.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return cancelled;
  });
}

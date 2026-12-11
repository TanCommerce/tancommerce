import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  cartCollection,
  checkoutAttemptCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import { recheckStripeCheckoutEvents } from "./stripe-webhook.ts";
import type { StripeCheckoutOptions } from "./types.ts";

const context = systemContext("start the verified shopper's confirmed Stripe checkout");
const collection = checkoutAttemptCollection.name;
const sessionDurationSeconds = 45 * 60;
const sessionIdSchema = z.string().regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/);
const stripeRequestSchema = z.object({
  stripeAccountId: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  stripeIdempotencyKey: z.string().min(1),
  stripeSessionId: sessionIdSchema.nullish(),
  stripeSessionOptions: z.object({
    livemode: z.boolean(),
    successUrl: z.url(),
    cancelUrl: z.url(),
    customerEmail: z.email().max(254).optional(),
  }),
});

type CheckoutDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];

function ownedAttempt(row: Awaited<ReturnType<StorageAdapter["getDocument"]>>, cartKey: string) {
  if (!row || row.deletedAt || row.doc.cartKey !== cartKey) {
    throw new CmsError("Checkout not found.", "NOT_FOUND");
  }
  return row;
}

function activeReservation(doc: CheckoutDocument) {
  const reservation = readReservation(doc);
  requireActive(reservation.expiresAt);
  if (reservation.reservationState !== "held") {
    throw new CmsError("This checkout has already finished.", "CONFLICT");
  }
  const { payableAmount, adjustments, currency, items } = reservation.quote;
  if (payableAmount === undefined || !adjustments) {
    throw new CmsError("Review and confirm a payable quote before starting checkout.", "CONFLICT", {
      reason: "REVIEW_REQUIRED",
    });
  }
  return { payableAmount, currency, items, expiresAt: reservation.expiresAt };
}

function requireActive(expiresAt: number) {
  if (expiresAt <= Date.now()) {
    throw new CmsError("The stock reservation expired. Review a new quote.", "CONFLICT", {
      reason: "RESERVATION_EXPIRED",
    });
  }
}

function returnUrl(value: string, checkoutId: string, livemode: boolean) {
  const url = URL.parse(value);
  const local =
    url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || url.username || url.password || (url.protocol !== "https:" && (livemode || !local))) {
    throw new CmsError("Configure a valid Stripe checkout return URL.", "NOT_CONFIGURED");
  }
  url.searchParams.set("checkoutId", checkoutId);
  return url.toString();
}

function readStripeRequest(doc: CheckoutDocument) {
  if (!doc.stripeAccountId && !doc.stripeIdempotencyKey && !doc.stripeSessionId) {
    return null;
  }
  const stored = stripeRequestSchema.safeParse({
    ...doc,
    stripeSessionId: doc.stripeSessionId || null,
  });
  if (!stored.success) {
    throw new CmsError("The stored Stripe checkout could not be read.", "INTERNAL");
  }
  return stored.data;
}

async function saveAttempt(
  id: string,
  current: CheckoutDocument,
  changes: Partial<z.infer<typeof stripeRequestSchema>> & { expiresAt?: number },
) {
  if (typeof current._revision !== "number") {
    throw new CmsError("The checkout revision could not be read.", "INTERNAL");
  }
  await commitDocument(
    collection,
    id,
    { ...current, ...changes, published: false },
    {
      ctx: context,
      actor: "tancommerce-checkout",
      expectedRevision: current._revision,
      expectedPendingVersion: 0,
    },
  );
}

async function requestStripe<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch {
    throw new CmsError("Stripe checkout could not be loaded. Retry this checkout.", "INTERNAL", {
      reason: "STRIPE_SESSION_UNAVAILABLE",
    });
  }
}

export async function startCheckout(
  name: string,
  owner: string,
  id: string,
  options?: StripeCheckoutOptions,
  customerEmail?: string,
) {
  const storage = await getCheckoutStorage();
  const cartKey = cartId(name, owner);
  const initial = ownedAttempt(await storage.getDocument(collection, id), cartKey);
  activeReservation(initial.doc);
  if (!options) {
    throw new CmsError("Stripe checkout is not configured.", "NOT_CONFIGURED");
  }
  const stripe = createStripeCheckoutClient();
  const stripeAccountId = await requestStripe(() => stripe.accountId());
  if (!stripeRequestSchema.shape.stripeAccountId.safeParse(stripeAccountId).success) {
    throw new CmsError("Stripe did not return a platform account.", "INTERNAL");
  }

  const prepared = await storage.transaction(async (tx) => {
    // Match confirmation's lock order and share its inventory locks when extending a hold.
    await tx.getDocument(cartCollection.name, cartKey);
    const row = ownedAttempt(await tx.getDocument(collection, id), cartKey);
    const reservation = activeReservation(row.doc);
    const existing = readStripeRequest(row.doc);
    if (existing) {
      if (
        customerEmail &&
        existing.stripeSessionOptions.customerEmail &&
        customerEmail !== existing.stripeSessionOptions.customerEmail
      ) {
        throw new CmsError(
          "This checkout uses a different email. Continue with the original email.",
          "CONFLICT",
        );
      }
      if (
        existing.stripeAccountId !== stripeAccountId ||
        existing.stripeSessionOptions.livemode !== stripe.livemode
      ) {
        throw new CmsError(
          "This checkout belongs to a different Stripe account or mode.",
          "CONFLICT",
        );
      }
      return { ...existing, ...reservation };
    }

    await tx.getDocuments(
      productVariantCollection.name,
      reservation.items.map(({ variantId }) => variantId),
    );
    requireActive(reservation.expiresAt);
    const expiresAt = (Math.ceil(Date.now() / 1000) + sessionDurationSeconds) * 1000;
    const checkout = {
      stripeAccountId,
      stripeIdempotencyKey: `tancommerce-${id}`,
      stripeSessionOptions: {
        livemode: stripe.livemode,
        successUrl: returnUrl(options.successUrl, id, stripe.livemode),
        cancelUrl: returnUrl(options.cancelUrl, id, stripe.livemode),
        customerEmail,
      },
      expiresAt,
    };
    await saveAttempt(id, row.doc, checkout);
    return { ...reservation, ...checkout, stripeSessionId: undefined };
  });

  requireActive(prepared.expiresAt);
  const expiresAt = prepared.expiresAt / 1000;
  const session = await requestStripe(() =>
    prepared.stripeSessionId
      ? stripe.retrieveSession(prepared.stripeSessionId)
      : stripe.createSession({
          orderDraftId: id,
          amount: { amount: prepared.payableAmount, currency: prepared.currency },
          successUrl: prepared.stripeSessionOptions.successUrl,
          cancelUrl: prepared.stripeSessionOptions.cancelUrl,
          idempotencyKey: prepared.stripeIdempotencyKey,
          expiresAt,
          customerEmail: prepared.stripeSessionOptions.customerEmail,
        }),
  );
  if (
    !sessionIdSchema.safeParse(session.id).success ||
    (prepared.stripeSessionId && session.id !== prepared.stripeSessionId) ||
    session.livemode !== prepared.stripeSessionOptions.livemode ||
    session.mode !== "payment" ||
    session.metadata?.checkoutAttemptId !== id ||
    session.amount_total !== prepared.payableAmount ||
    session.currency?.toUpperCase() !== prepared.currency ||
    session.expires_at !== expiresAt
  ) {
    throw new CmsError(
      "Stripe returned a session that does not match the confirmed checkout.",
      "INTERNAL",
    );
  }

  if (!prepared.stripeSessionId) {
    await storage.transaction(async (tx) => {
      const row = ownedAttempt(await tx.getDocument(collection, id), cartKey);
      const existing = readStripeRequest(row.doc);
      if (
        existing?.stripeIdempotencyKey !== prepared.stripeIdempotencyKey ||
        (existing.stripeSessionId && existing.stripeSessionId !== session.id)
      ) {
        throw new CmsError("The Stripe checkout reference changed.", "CONFLICT");
      }
      if (!existing.stripeSessionId) {
        await saveAttempt(id, row.doc, { stripeSessionId: session.id });
      }
    });
    await recheckStripeCheckoutEvents(id, stripe);
  }

  const refreshed = ownedAttempt(await storage.getDocument(collection, id), cartKey);
  activeReservation(refreshed.doc);
  if (session.status !== "open" || !session.url) {
    throw new CmsError("The Stripe session is no longer open.", "CONFLICT", {
      reason: "SESSION_NOT_OPEN",
    });
  }
  const url = URL.parse(session.url);
  if (url?.protocol !== "https:" || url.username || url.password) {
    throw new CmsError("Stripe did not return a valid checkout URL.", "INTERNAL");
  }
  return { checkoutId: id, url: session.url };
}

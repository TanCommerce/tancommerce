import { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { CmsError } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { assertCouponBillingEmail } from "./coupon.ts";
import { requireReservedSellingCountry } from "./store-selling-countries.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  cartCollection,
  checkoutAttemptCollection,
  orderCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import {
  assertStripeIdentity,
  hasProviderIdentity,
  stripeIdentityKey,
} from "./payment-provider/stripe-identity.ts";
import { recheckStripeCheckoutEvents } from "./stripe-webhook.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { readExistingOrderPaymentTarget } from "./existing-order-payment.ts";
import {
  bindStripeMarketplaceDestinations,
  prepareStripeMarketplaceDestinations,
  readStripeMarketplaceRouting,
} from "./marketplace-onboarding.ts";
import { inspectStripeRecipient } from "./payment-provider/stripe-recipient.ts";
import type { StripeCheckoutOptions, StripeMarketplaceOptions } from "./types.ts";

const collection = checkoutAttemptCollection.name;
const sessionDurationSeconds = 45 * 60;
const sessionIdSchema = z.string().regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/);
const stripeRequestSchema = z.object({
  stripeAccountId: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  stripeIdempotencyKey: z.string().min(1),
  stripeSessionId: sessionIdSchema.nullish(),
  stripeSessionOptions: z.object({
    livemode: z.boolean(),
    paymentElement: z.literal(true).optional(),
    successUrl: z.url(),
    cancelUrl: z.url(),
    customerEmail: z.email().max(254).optional(),
    customerId: z
      .string()
      .regex(/^cus_[a-zA-Z0-9]{1,64}$/)
      .optional(),
    expiresAt: z.int().positive().optional(),
  }),
});

type CheckoutDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];
type CheckoutTransaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];

async function assertLegacyStripeReferenceAvailable(
  tx: CheckoutTransaction,
  attemptId: string,
  account: string,
  field: "stripeIdempotencyKey" | "stripeSessionId",
  value: string,
) {
  const matches = await tx.queryDocuments({
    collections: [collection],
    includeDeleted: true,
    where: [
      { field: "stripeAccountId", value: account, scalar: true },
      { field, value, scalar: true },
    ],
    limit: 2,
  });
  if (matches.items.some((item) => item.id !== attemptId)) {
    throw new CmsError("The Stripe payment reference belongs to another checkout.", "CONFLICT");
  }
}

function ownedAttempt(row: Awaited<ReturnType<StorageAdapter["getDocument"]>>, cartKey: string) {
  if (!row || row.deletedAt || row.doc.cartKey !== cartKey) {
    throw new CmsError("Checkout not found.", "NOT_FOUND");
  }
  return row;
}

type MarketplaceStart = Parameters<typeof bindStripeMarketplaceDestinations>[0];
function activeReservation(doc: CheckoutDocument, marketplace?: MarketplaceStart) {
  let transferGroup: string | undefined;
  if (marketplace) {
    try {
      transferGroup = readStripeMarketplaceRouting(
        doc,
        marketplace.checkoutId,
        marketplace.scope,
      ).transferGroup;
    } catch {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
  } else if (hasMarketplaceState(doc)) {
    throw new CmsError("Marketplace payment routing is not configured.", "NOT_CONFIGURED");
  }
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
  return {
    payableAmount,
    tax: adjustments.tax,
    currency,
    items,
    couponCodes: reservation.couponCodes,
    expiresAt: reservation.expiresAt,
    transferGroup,
  };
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
  assertStripeIdentity(doc);
  if (!doc.stripeAccountId && !doc.stripeIdempotencyKey && !doc.stripeSessionId) {
    if (hasProviderIdentity(doc.providerIdentity)) {
      throw new CmsError("This checkout belongs to another payment request.", "CONFLICT");
    }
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
  tx: CheckoutTransaction,
  id: string,
  current: CheckoutDocument,
  changes: Partial<z.infer<typeof stripeRequestSchema>> & {
    expiresAt?: number;
    providerReferenceKey?: string;
    providerSessionKey?: string;
    providerIdentity?: {
      provider: "stripe";
      account: string;
      environment: "test" | "live";
      reference: string;
      session?: string;
    };
  },
) {
  if (typeof current._revision !== "number") {
    throw new CmsError("The checkout revision could not be read.", "INTERNAL");
  }
  const pending = await tx.getPendingFor(collection, id);
  if (pending) {
    throw new CmsError("The checkout has a pending authoring change.", "CONFLICT");
  }
  const updatedAt = new Date().toISOString();
  const doc = {
    ...current,
    ...changes,
    published: false,
    updatedAt,
    _revision: current._revision + 1,
  };
  await tx.putDocument(
    { collection, id, updatedAt, doc },
    {
      published: false,
      locale: "en",
      slug: null,
      title: typeof current.cartKey === "string" ? current.cartKey : id,
      publishAt: null,
      unpublishAt: null,
      deletedAt: null,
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

async function startCheckout(
  name: string,
  owner: string,
  id: string,
  options?: StripeCheckoutOptions,
  customerEmail?: string,
  marketplace?: MarketplaceStart,
  stripeCustomerId?: string,
) {
  const marketplaceConfig = marketplace
    ? { ...marketplace, scope: { ...marketplace.scope } }
    : undefined;
  const storage = await getCheckoutStorage();
  const cartKey = cartId(name, owner);
  const initial = ownedAttempt(await storage.getDocument(collection, id), cartKey);
  activeReservation(initial.doc, marketplaceConfig);
  await requireReservedSellingCountry(initial.doc, storage);
  if (!options) {
    throw new CmsError("Stripe checkout is not configured.", "NOT_CONFIGURED");
  }
  const stripe = createStripeCheckoutClient();
  const publishableKey = options.paymentElement?.publishableKey;
  if (
    options.paymentElement &&
    (!publishableKey ||
      !/^pk_(test|live)_[a-zA-Z0-9]+$/.test(publishableKey) ||
      publishableKey.startsWith("pk_live_") !== stripe.livemode)
  ) {
    throw new CmsError(
      "Configure a Stripe publishable key for this checkout mode.",
      "NOT_CONFIGURED",
    );
  }
  const stripeAccountId = await requestStripe(() => stripe.accountId());
  if (!stripeRequestSchema.shape.stripeAccountId.safeParse(stripeAccountId).success) {
    throw new CmsError("Stripe did not return a platform account.", "INTERNAL");
  }
  if (
    marketplaceConfig &&
    (marketplaceConfig.checkoutId !== id ||
      marketplaceConfig.scope.account !== stripeAccountId ||
      (marketplaceConfig.scope.environment === "live") !== stripe.livemode)
  ) {
    throw new CmsError("Marketplace provider account is unavailable.", "NOT_CONFIGURED");
  }

  const prepared = await storage.transaction(async (tx) => {
    // Match confirmation's lock order and share its inventory locks when extending a hold.
    await tx.getDocument(cartCollection.name, cartKey);
    const row = ownedAttempt(await tx.getDocument(collection, id), cartKey);
    if (
      marketplaceConfig &&
      (await bindStripeMarketplaceDestinations(marketplaceConfig)).status !== "bound"
    ) {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
    const reservation = activeReservation(row.doc, marketplaceConfig);
    const taxCalculation = readCheckoutStripeTax(row.doc.stripeTaxCalculation);
    if (
      (options.stripeTax && !taxCalculation) ||
      (taxCalculation &&
        (taxCalculation.account !== stripeAccountId ||
          (taxCalculation.environment === "live") !== stripe.livemode ||
          taxCalculation.currency !== reservation.currency ||
          taxCalculation.amountTotal !== reservation.payableAmount ||
          taxCalculation.tax !== reservation.tax ||
          (taxCalculation.expiresAt !== undefined &&
            taxCalculation.expiresAt <= Math.floor(Date.now() / 1000))))
    ) {
      throw new CmsError("Review and confirm the checkout tax again.", "CONFLICT", {
        reason: "STRIPE_TAX_UNAVAILABLE",
      });
    }
    await requireReservedSellingCountry(row.doc, tx);
    await assertCouponBillingEmail(reservation.couponCodes, customerEmail, tx);
    const existing = readStripeRequest(row.doc);
    if (existing) {
      if (Boolean(existing.stripeSessionOptions.paymentElement) !== Boolean(publishableKey)) {
        throw new CmsError("This checkout uses a different payment presentation.", "CONFLICT");
      }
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
      if ((existing.stripeSessionOptions.customerId ?? null) !== (stripeCustomerId ?? null)) {
        throw new CmsError(
          "This checkout's saved payment account changed. Start a new checkout to continue.",
          "CONFLICT",
        );
      }
      if (
        !hasProviderIdentity(row.doc.providerIdentity) ||
        !row.doc.providerReferenceKey ||
        (existing.stripeSessionId && !row.doc.providerSessionKey)
      ) {
        await assertLegacyStripeReferenceAvailable(
          tx,
          id,
          existing.stripeAccountId,
          "stripeIdempotencyKey",
          existing.stripeIdempotencyKey,
        );
        if (existing.stripeSessionId) {
          await assertLegacyStripeReferenceAvailable(
            tx,
            id,
            existing.stripeAccountId,
            "stripeSessionId",
            existing.stripeSessionId,
          );
        }
        const environment = existing.stripeSessionOptions.livemode ? "live" : "test";
        const sessionKey = existing.stripeSessionId
          ? stripeIdentityKey(
              "session",
              existing.stripeAccountId,
              environment,
              existing.stripeSessionId,
            )
          : undefined;
        const changes: Parameters<typeof saveAttempt>[2] = {
          providerReferenceKey: stripeIdentityKey(
            "reference",
            existing.stripeAccountId,
            environment,
            existing.stripeIdempotencyKey,
          ),
          providerIdentity: {
            provider: "stripe",
            account: existing.stripeAccountId,
            environment,
            reference: existing.stripeIdempotencyKey,
            ...(existing.stripeSessionId ? { session: existing.stripeSessionId } : null),
          },
        };
        if (sessionKey) {
          changes.providerSessionKey = sessionKey;
        }
        await saveAttempt(tx, id, row.doc, changes);
      }
      return { ...existing, ...reservation };
    }

    await tx.getDocuments(
      productVariantCollection.name,
      reservation.items.map(({ variantId }) => variantId),
    );
    requireActive(reservation.expiresAt);
    const sessionExpiresAt = (Math.ceil(Date.now() / 1000) + sessionDurationSeconds) * 1000;
    const checkout = {
      stripeAccountId,
      stripeIdempotencyKey: `tancommerce-${id}`,
      providerReferenceKey: stripeIdentityKey(
        "reference",
        stripeAccountId,
        stripe.livemode ? "live" : "test",
        `tancommerce-${id}`,
      ),
      providerIdentity: {
        provider: "stripe" as const,
        account: stripeAccountId,
        environment: stripe.livemode ? ("live" as const) : ("test" as const),
        reference: `tancommerce-${id}`,
      },
      stripeSessionOptions: {
        livemode: stripe.livemode,
        ...(publishableKey ? { paymentElement: true as const } : null),
        successUrl: returnUrl(options.successUrl, id, stripe.livemode),
        cancelUrl: returnUrl(options.cancelUrl, id, stripe.livemode),
        customerEmail,
        customerId: stripeCustomerId,
        expiresAt: sessionExpiresAt,
      },
    };
    await assertLegacyStripeReferenceAvailable(
      tx,
      id,
      stripeAccountId,
      "stripeIdempotencyKey",
      checkout.stripeIdempotencyKey,
    );
    await saveAttempt(tx, id, row.doc, checkout);
    return { ...reservation, ...checkout, stripeSessionId: undefined };
  });

  requireActive(prepared.expiresAt);
  const sessionExpiresAt = prepared.stripeSessionOptions.expiresAt ?? prepared.expiresAt;
  const expiresAt = sessionExpiresAt / 1000;
  const session = await requestStripe(() =>
    prepared.stripeSessionId
      ? stripe.retrieveSession(prepared.stripeSessionId)
      : stripe.createSession({
          orderDraftId: id,
          paymentElement: prepared.stripeSessionOptions.paymentElement,
          amount: { amount: prepared.payableAmount, currency: prepared.currency },
          successUrl: prepared.stripeSessionOptions.successUrl,
          cancelUrl: prepared.stripeSessionOptions.cancelUrl,
          idempotencyKey: prepared.stripeIdempotencyKey,
          expiresAt,
          customerEmail: prepared.stripeSessionOptions.customerEmail,
          customerId: prepared.stripeSessionOptions.customerId,
          transferGroup: prepared.transferGroup,
        }),
  );
  const sessionCustomerId =
    typeof session.customer === "string" ? session.customer : (session.customer?.id ?? undefined);
  if (
    !sessionIdSchema.safeParse(session.id).success ||
    !session.id.startsWith(prepared.stripeSessionOptions.livemode ? "cs_live_" : "cs_test_") ||
    (prepared.stripeSessionId && session.id !== prepared.stripeSessionId) ||
    session.livemode !== prepared.stripeSessionOptions.livemode ||
    session.mode !== "payment" ||
    (session.ui_mode === "elements") !== Boolean(publishableKey) ||
    session.metadata?.checkoutAttemptId !== id ||
    session.amount_total !== prepared.payableAmount ||
    session.currency?.toUpperCase() !== prepared.currency ||
    (sessionCustomerId ?? null) !== (prepared.stripeSessionOptions.customerId ?? null) ||
    (marketplaceConfig &&
      (!Array.isArray(session.payment_method_types) ||
        session.payment_method_types.length !== 1 ||
        session.payment_method_types[0] !== "card")) ||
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
      activeReservation(row.doc, marketplaceConfig);
      const existing = readStripeRequest(row.doc);
      if (
        existing?.stripeIdempotencyKey !== prepared.stripeIdempotencyKey ||
        (existing.stripeSessionId && existing.stripeSessionId !== session.id)
      ) {
        throw new CmsError("The Stripe checkout reference changed.", "CONFLICT");
      }
      if (!existing.stripeSessionId) {
        await assertLegacyStripeReferenceAvailable(
          tx,
          id,
          existing.stripeAccountId,
          "stripeSessionId",
          session.id,
        );
        await saveAttempt(tx, id, row.doc, {
          stripeSessionId: session.id,
          providerSessionKey: stripeIdentityKey(
            "session",
            existing.stripeAccountId,
            existing.stripeSessionOptions.livemode ? "live" : "test",
            session.id,
          ),
          providerIdentity: {
            provider: "stripe",
            account: existing.stripeAccountId,
            environment: existing.stripeSessionOptions.livemode ? "live" : "test",
            reference: existing.stripeIdempotencyKey,
            session: session.id,
          },
        });
      }
    });
    await recheckStripeCheckoutEvents(id, stripe);
  }

  const refreshed = ownedAttempt(await storage.getDocument(collection, id), cartKey);
  activeReservation(refreshed.doc, marketplaceConfig);
  const finalRequest = readStripeRequest(refreshed.doc);
  if (
    !finalRequest ||
    finalRequest.stripeAccountId !== prepared.stripeAccountId ||
    finalRequest.stripeIdempotencyKey !== prepared.stripeIdempotencyKey ||
    finalRequest.stripeSessionId !== session.id ||
    finalRequest.stripeSessionOptions.livemode !== prepared.stripeSessionOptions.livemode ||
    finalRequest.stripeSessionOptions.paymentElement !==
      prepared.stripeSessionOptions.paymentElement ||
    (finalRequest.stripeSessionOptions.expiresAt ?? refreshed.doc.expiresAt) !== sessionExpiresAt
  ) {
    throw new CmsError("The checkout payment identity changed.", "CONFLICT");
  }
  if (session.status !== "open") {
    throw new CmsError("The Stripe session is no longer open.", "CONFLICT", {
      reason: "SESSION_NOT_OPEN",
    });
  }
  if (publishableKey) {
    if (!session.client_secret?.startsWith(`${session.id}_secret_`)) {
      throw new CmsError("Stripe did not return a client secret for this checkout.", "INTERNAL");
    }
    return {
      checkoutId: id,
      paymentElement: {
        publishableKey,
        clientSecret: session.client_secret,
        returnUrl: finalRequest.stripeSessionOptions.successUrl,
      },
    };
  }
  const url = URL.parse(session.url ?? "");
  if (url?.protocol !== "https:" || url.username || url.password) {
    throw new CmsError("Stripe did not return a valid checkout URL.", "INTERNAL");
  }
  return { checkoutId: id, url: url.href };
}

/** Start an idempotent first-party Stripe Session for a verified unpaid offline order. */
export async function startExistingStripeOrderPayment(
  name: string,
  owner: string,
  orderId: string,
  request: Request | undefined,
  options: StripeCheckoutOptions,
) {
  if (!request) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
  const id = z
    .string()
    .regex(/^checkout-[a-f0-9]{64}$/)
    .parse(orderId);
  const storage = await getCheckoutStorage();
  const key = cartId(name, owner);
  const initialAttempt = ownedAttempt(await storage.getDocument(collection, id), key);
  const initialOrder = await storage.getDocument(orderCollection.name, id);
  if (!initialOrder || initialOrder.deletedAt) {
    throw new CmsError("This order is not eligible for payment.", "CONFLICT");
  }
  const initialTarget = readExistingOrderPaymentTarget(name, initialOrder, initialAttempt, {
    allowPaymentAttempt: true,
  });
  if (hasMarketplaceState(initialAttempt.doc)) {
    throw new CmsError("Marketplace order payment is unavailable.", "NOT_CONFIGURED");
  }
  const stripe = createStripeCheckoutClient();
  const stripeAccountId = await requestStripe(() => stripe.accountId());
  if (!stripeRequestSchema.shape.stripeAccountId.safeParse(stripeAccountId).success) {
    throw new CmsError("Stripe did not return a platform account.", "INTERNAL");
  }
  let stripeCustomerId: string | undefined;
  if (options.resolveStripeCustomerId) {
    const resolved = await options.resolveStripeCustomerId({ request, owner });
    if (resolved !== null) {
      const valid = z
        .string()
        .regex(/^cus_[a-zA-Z0-9]{1,64}$/)
        .safeParse(resolved);
      if (!valid.success) {
        throw new CmsError("The configured Stripe Customer could not be used.", "NOT_CONFIGURED");
      }
      stripeCustomerId = valid.data;
    }
  }
  const prepared = await storage.transaction(async (tx) => {
    await tx.getDocument(cartCollection.name, key);
    const row = ownedAttempt(await tx.getDocument(collection, id), key);
    const order = await tx.getDocument(orderCollection.name, id);
    if (!order || order.deletedAt || hasMarketplaceState(row.doc)) {
      throw new CmsError("This order is not eligible for payment.", "CONFLICT");
    }
    const target = readExistingOrderPaymentTarget(name, order, row, { allowPaymentAttempt: true });
    if (
      target.amount.amount !== initialTarget.amount.amount ||
      target.amount.currency !== initialTarget.amount.currency ||
      target.customerEmail !== initialTarget.customerEmail
    ) {
      throw new CmsError("This order changed while payment was starting.", "CONFLICT");
    }
    const existing = readStripeRequest(row.doc);
    if (existing) {
      if (
        existing.stripeAccountId !== stripeAccountId ||
        existing.stripeSessionOptions.livemode !== stripe.livemode ||
        existing.stripeSessionOptions.customerEmail !== target.customerEmail ||
        (existing.stripeSessionOptions.customerId ?? null) !== (stripeCustomerId ?? null)
      ) {
        throw new CmsError("This order belongs to a different Stripe payment request.", "CONFLICT");
      }
      return { ...existing, amount: target.amount };
    }
    const hasStoredProviderAttempt =
      row.doc.providerAttempt !== undefined &&
      row.doc.providerAttempt !== null &&
      !(
        typeof row.doc.providerAttempt === "object" &&
        !Array.isArray(row.doc.providerAttempt) &&
        Object.keys(row.doc.providerAttempt).length === 0
      );
    if (
      hasProviderIdentity(row.doc.providerIdentity) ||
      hasStoredProviderAttempt ||
      Boolean(row.doc.providerReferenceKey) ||
      Boolean(row.doc.providerSessionKey)
    ) {
      throw new CmsError("This order already has a payment request.", "CONFLICT");
    }
    const idempotencyKey = `tancommerce-${id}`;
    await assertLegacyStripeReferenceAvailable(
      tx,
      id,
      stripeAccountId,
      "stripeIdempotencyKey",
      idempotencyKey,
    );
    const expiresAt = (Math.ceil(Date.now() / 1000) + sessionDurationSeconds) * 1000;
    const environment: "live" | "test" = stripe.livemode ? "live" : "test";
    const successUrl = returnUrl(options.successUrl, id, stripe.livemode);
    const cancelUrl = returnUrl(options.cancelUrl, id, stripe.livemode);
    const checkout = {
      stripeAccountId,
      stripeIdempotencyKey: idempotencyKey,
      providerReferenceKey: stripeIdentityKey(
        "reference",
        stripeAccountId,
        environment,
        idempotencyKey,
      ),
      providerIdentity: {
        provider: "stripe" as const,
        account: stripeAccountId,
        environment,
        reference: idempotencyKey,
      },
      stripeSessionOptions: {
        livemode: stripe.livemode,
        successUrl,
        cancelUrl,
        customerEmail: target.customerEmail,
        customerId: stripeCustomerId,
        expiresAt,
      },
    };
    await saveAttempt(tx, id, row.doc, checkout);
    return { ...checkout, stripeSessionId: undefined, amount: target.amount };
  });

  const expiresAt = prepared.stripeSessionOptions.expiresAt;
  if (!expiresAt) {
    throw new CmsError("The Stripe payment session could not be prepared.", "INTERNAL");
  }
  const session = await requestStripe(() =>
    prepared.stripeSessionId
      ? stripe.retrieveSession(prepared.stripeSessionId)
      : stripe.createSession({
          orderDraftId: id,
          amount: prepared.amount,
          successUrl: prepared.stripeSessionOptions.successUrl,
          cancelUrl: prepared.stripeSessionOptions.cancelUrl,
          idempotencyKey: prepared.stripeIdempotencyKey,
          expiresAt: expiresAt / 1000,
          customerEmail: prepared.stripeSessionOptions.customerEmail,
          customerId: prepared.stripeSessionOptions.customerId,
        }),
  );
  const sessionCustomerId =
    typeof session.customer === "string" ? session.customer : session.customer?.id;
  const url = URL.parse(session.url ?? "");
  if (
    !sessionIdSchema.safeParse(session.id).success ||
    !session.id.startsWith(stripe.livemode ? "cs_live_" : "cs_test_") ||
    session.livemode !== stripe.livemode ||
    session.mode !== "payment" ||
    session.metadata?.checkoutAttemptId !== id ||
    session.amount_total !== prepared.amount.amount ||
    session.currency?.toUpperCase() !== prepared.amount.currency ||
    session.expires_at !== expiresAt / 1000 ||
    (sessionCustomerId ?? null) !== (prepared.stripeSessionOptions.customerId ?? null) ||
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password
  ) {
    throw new CmsError("Stripe returned a session that does not match the order.", "INTERNAL");
  }
  if (!prepared.stripeSessionId) {
    await storage.transaction(async (tx) => {
      const row = ownedAttempt(await tx.getDocument(collection, id), key);
      const order = await tx.getDocument(orderCollection.name, id);
      if (!order || order.deletedAt) {
        throw new CmsError("This order is not eligible for payment.", "CONFLICT");
      }
      const target = readExistingOrderPaymentTarget(name, order, row, {
        allowPaymentAttempt: true,
      });
      const current = readStripeRequest(row.doc);
      if (
        !current ||
        current.stripeIdempotencyKey !== prepared.stripeIdempotencyKey ||
        current.stripeAccountId !== stripeAccountId ||
        target.amount.amount !== prepared.amount.amount ||
        target.amount.currency !== prepared.amount.currency
      ) {
        throw new CmsError("The Stripe order payment identity changed.", "CONFLICT");
      }
      await assertLegacyStripeReferenceAvailable(
        tx,
        id,
        stripeAccountId,
        "stripeSessionId",
        session.id,
      );
      await saveAttempt(tx, id, row.doc, {
        stripeSessionId: session.id,
        providerSessionKey: stripeIdentityKey(
          "session",
          stripeAccountId,
          stripe.livemode ? "live" : "test",
          session.id,
        ),
        providerIdentity: {
          provider: "stripe",
          account: stripeAccountId,
          environment: stripe.livemode ? "live" : "test",
          reference: prepared.stripeIdempotencyKey,
          session: session.id,
        },
      });
    });
    await recheckStripeCheckoutEvents(id, stripe);
  }
  const refreshed = ownedAttempt(await storage.getDocument(collection, id), key);
  const order = await storage.getDocument(orderCollection.name, id);
  if (!order || order.deletedAt) {
    throw new CmsError("This order is not eligible for payment.", "CONFLICT");
  }
  readExistingOrderPaymentTarget(name, order, refreshed, { allowPaymentAttempt: true });
  if (session.status !== "open") {
    return { status: "unknown" as const, checkoutId: id };
  }
  return { status: "ready" as const, checkoutId: id, url: url.href };
}

/** Server-selected marketplace routing, bound before the provider request. */
export async function startStripeMarketplaceCheckout(
  name: string,
  owner: string,
  id: string,
  options: StripeCheckoutOptions,
  marketplace: MarketplaceStart,
  customerEmail?: string,
) {
  const binding = { ...marketplace, scope: { ...marketplace.scope } };
  if (binding.checkoutId !== id) {
    throw new CmsError("Checkout not found.", "NOT_FOUND");
  }
  const storage = await getCheckoutStorage();
  ownedAttempt(await storage.getDocument(collection, id), cartId(name, owner));
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  const prepared = await prepareStripeMarketplaceDestinations(binding);
  if (!secretKey || prepared.status !== "ready") {
    throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
  }
  for (const seller of prepared.sellers) {
    const capability = await inspectStripeRecipient({
      scope: binding.scope,
      secretKey,
      recipientId: seller.recipientId,
      country: seller.country,
      currency: prepared.currency,
    });
    if (capability.status !== "capability_active") {
      throw new CmsError(
        "A seller cannot currently receive marketplace payments.",
        "NOT_CONFIGURED",
      );
    }
  }
  if ((await bindStripeMarketplaceDestinations(binding)).status !== "bound") {
    throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
  }
  const bound = ownedAttempt(await storage.getDocument(collection, id), cartId(name, owner));
  const route = readStripeMarketplaceRouting(bound.doc, id, binding.scope);
  const stable = (sellers: typeof prepared.sellers) =>
    sellers.map(({ sellerId, recipientId, country, amount, subjectHash, proofHash }) => ({
      sellerId,
      recipientId,
      country,
      amount,
      subjectHash,
      proofHash,
    }));
  if (
    route.currency !== prepared.currency ||
    JSON.stringify(stable(route.sellers)) !== JSON.stringify(stable(prepared.sellers))
  ) {
    throw new CmsError("Marketplace payment routing changed during verification.", "CONFLICT");
  }
  return startCheckout(name, owner, id, options, customerEmail, binding);
}

/** Select routing from the owned server-side attempt, never from shopper input. */
export async function startConfiguredCheckout(
  name: string,
  owner: string,
  id: string,
  request: Request,
  options: StripeCheckoutOptions | undefined,
  marketplace: StripeMarketplaceOptions | undefined,
  customerEmail?: string,
) {
  const storage = await getCheckoutStorage();
  const attempt = ownedAttempt(await storage.getDocument(collection, id), cartId(name, owner));
  if (!hasMarketplaceState(attempt.doc)) {
    activeReservation(attempt.doc);
    let stripeCustomerId: string | undefined;
    if (options?.resolveStripeCustomerId) {
      const resolved = await options.resolveStripeCustomerId({ request, owner });
      if (resolved !== null) {
        const validCustomerId = z
          .string()
          .regex(/^cus_[a-zA-Z0-9]{1,64}$/)
          .safeParse(resolved);
        if (!validCustomerId.success) {
          throw new CmsError("The configured Stripe Customer could not be used.", "NOT_CONFIGURED");
        }
        stripeCustomerId = validCustomerId.data;
      }
    }
    return startCheckout(name, owner, id, options, customerEmail, undefined, stripeCustomerId);
  }
  if (!options || !marketplace || marketplace.recoveryScheduled !== true) {
    throw new CmsError("Marketplace payment routing is not configured.", "NOT_CONFIGURED");
  }
  return startStripeMarketplaceCheckout(
    name,
    owner,
    id,
    options,
    {
      checkoutId: id,
      scope: { ...marketplace.scope },
      resolveSellerSubjects: marketplace.resolveSellerSubjects,
    },
    customerEmail,
  );
}

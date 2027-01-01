import { readCheckoutStripeTax } from "./stripe-tax-settlement.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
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
import { submitHostedCheckoutOnce } from "./payment-provider/hosted-attempt.ts";
import {
  assertCheckoutRequirements,
  validatePaymentProviderScope,
} from "./payment-provider/registry.ts";
import type { createScopedPaymentProviderRegistry } from "./payment-provider/registry.ts";
import { hasProviderIdentity } from "./payment-provider/stripe-identity.ts";
import type { CheckoutRequirements, PaymentProviderScope } from "./payment-provider/types.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { readExistingOrderPaymentTarget } from "./existing-order-payment.ts";
import {
  bindFlutterwaveMarketplaceDestinations,
  bindPaystackMarketplaceDestinations,
  readFlutterwaveMarketplaceRouting,
  readPaystackMarketplaceRouting,
} from "./marketplace-onboarding.ts";

const context = systemContext("start a scoped provider checkout");
const idSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const scopeSchema = z.strictObject({
  marketplace: z.string().min(1),
  account: z.string().min(1),
  environment: z.enum(["test", "live"]),
});
export const providerAttemptSchema = z.strictObject({
  provider: z.string().min(1),
  scope: scopeSchema,
  reference: z.string().min(1),
  digest: z.hash("sha256"),
  customerEmail: z.email().max(254).optional(),
  state: z.enum(["dispatching", "ready", "unknown"]),
  url: z.url().optional(),
  session: z.string().min(1).max(256).optional(),
});
const identitySchema = z.strictObject({
  provider: z.string().min(1),
  account: z.string().min(1),
  environment: z.enum(["test", "live"]),
  reference: z.string().min(1),
  session: z.string().min(1).max(256).optional(),
});
const empty = z.strictObject({});
type StoredDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];
type ProviderAttempt = z.infer<typeof providerAttemptSchema>;

type Options = {
  registry: ReturnType<typeof createScopedPaymentProviderRegistry>;
  scope: PaymentProviderScope;
  providerId: string;
  requirements: CheckoutRequirements;
  successUrl: string;
  cancelUrl: string;
  /** Trusted seller identity resolver; the host must lock its identity data during resolution. */
  marketplace?: Pick<
    Parameters<typeof bindPaystackMarketplaceDestinations>[0],
    "resolveSellerSubjects"
  >;
};
function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
/** Flutterwave v4 references are limited to 42 alphanumeric or hyphen characters. */
export function providerCheckoutReference(
  provider: string,
  scope: PaymentProviderScope,
  checkoutId: string,
) {
  if (provider !== "flutterwave") {
    return `tc-${checkoutId}`;
  }
  return `flw-${hash(JSON.stringify([provider, scope.marketplace, scope.account, scope.environment, checkoutId])).slice(0, 38)}`;
}
export function providerCheckoutIdentityKey(
  provider: string,
  scope: PaymentProviderScope,
  reference: string,
  kind: "reference" | "session",
) {
  return hash(JSON.stringify([provider, scope.account, scope.environment, kind, reference]));
}
function safeUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    throw new CmsError("Checkout return URL is not configured.", "NOT_CONFIGURED");
  }
  return url.href;
}

export function assertProviderAttemptIdentity(doc: StoredDocument, attempt: ProviderAttempt) {
  const identity = identitySchema.safeParse(doc.providerIdentity);
  const expectedSessionKey = attempt.session
    ? providerCheckoutIdentityKey(attempt.provider, attempt.scope, attempt.session, "session")
    : "";
  const url = attempt.url ? URL.parse(attempt.url) : null;
  if (
    !identity.success ||
    identity.data.provider !== attempt.provider ||
    identity.data.account !== attempt.scope.account ||
    identity.data.environment !== attempt.scope.environment ||
    identity.data.reference !== attempt.reference ||
    doc.providerReferenceKey !==
      providerCheckoutIdentityKey(
        attempt.provider,
        attempt.scope,
        attempt.reference,
        "reference",
      ) ||
    (identity.data.session ?? null) !== (attempt.session ?? null) ||
    (doc.providerSessionKey || "") !== expectedSessionKey ||
    (attempt.state === "ready" &&
      (!url || url.protocol !== "https:" || url.username || url.password)) ||
    (attempt.state !== "ready" && (attempt.url !== undefined || attempt.session !== undefined))
  ) {
    throw new CmsError("Checkout payment identity is inconsistent.", "CONFLICT");
  }
}

/** Internal boundary: caller must resolve provider and requirements from trusted server state. */
export async function startProviderCheckout(
  name: string,
  owner: string,
  checkoutId: string,
  options: Options,
  customerEmailInput: string | undefined,
  paymentTarget: "checkout" | "existing_order" = "checkout",
) {
  const id = idSchema.parse(checkoutId);
  const scope = validatePaymentProviderScope(options.scope);
  const providerId = z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .parse(options.providerId);
  const requestedEmail = customerEmailInput
    ? z.email().max(254).parse(customerEmailInput)
    : undefined;
  if (paymentTarget === "checkout" && !requestedEmail) {
    throw new CmsError("A checkout email is required.", "BAD_REQUEST");
  }
  const successUrl = safeUrl(options.successUrl);
  const cancelUrl = safeUrl(options.cancelUrl);
  const provider = options.registry.requireCheckout(scope, providerId, options.requirements);
  const requirements = assertCheckoutRequirements(provider, options.requirements);
  if (requirements.style !== "hosted") {
    throw new CmsError("Hosted checkout is unavailable.", "NOT_CONFIGURED");
  }
  const storage = await getCheckoutStorage();
  const key = cartId(name, owner);
  const reference = providerCheckoutReference(providerId, scope, id);
  const initial = await storage.getDocument(checkoutAttemptCollection.name, id);
  if (!initial || initial.deletedAt || initial.doc.cartKey !== key) {
    throw new CmsError("Checkout not found.", "NOT_FOUND");
  }
  const initialOrder =
    paymentTarget === "existing_order" ? await storage.getDocument(orderCollection.name, id) : null;
  const initialTarget =
    paymentTarget === "existing_order" && initialOrder && !initialOrder.deletedAt
      ? readExistingOrderPaymentTarget(name, initialOrder, initial, {
          allowPaymentAttempt:
            initial.doc.providerAttempt !== undefined && initial.doc.providerAttempt !== null,
        })
      : undefined;
  if (paymentTarget === "existing_order" && !initialTarget) {
    throw new CmsError("This order is not eligible for payment.", "CONFLICT");
  }
  const email = initialTarget?.customerEmail ?? requestedEmail;
  if (!email) {
    throw new CmsError("This order is not eligible for payment.", "CONFLICT");
  }
  if (paymentTarget === "checkout") {
    await requireReservedSellingCountry(initial.doc, storage);
  }
  if (paymentTarget === "existing_order" && hasMarketplaceState(initial.doc)) {
    throw new CmsError("Order payment is unavailable for marketplace orders.", "NOT_CONFIGURED");
  }
  if (paymentTarget === "existing_order" && options.requirements.marketplace) {
    throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
  }
  if (paymentTarget === "checkout" && hasMarketplaceState(initial.doc)) {
    const marketplace = requirements.marketplace;
    if (
      !options.marketplace ||
      !marketplace ||
      marketplace.feeBearer !== "platform" ||
      (providerId === "paystack" && marketplace.timing !== "payment") ||
      (providerId === "flutterwave" && marketplace.timing !== "fulfillment") ||
      (providerId !== "paystack" && providerId !== "flutterwave")
    ) {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
    const binding =
      providerId === "paystack"
        ? await bindPaystackMarketplaceDestinations({
            checkoutId: id,
            scope,
            resolveSellerSubjects: options.marketplace.resolveSellerSubjects,
          })
        : await bindFlutterwaveMarketplaceDestinations({
            checkoutId: id,
            scope,
            resolveSellerSubjects: options.marketplace.resolveSellerSubjects,
          });
    if (binding.status !== "bound") {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
  } else if (requirements.marketplace) {
    throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
  }
  const prepared = await storage.transaction(async (tx) => {
    await tx.getDocument(cartCollection.name, key);
    const row = await tx.getDocument(checkoutAttemptCollection.name, id);
    if (!row || row.deletedAt || row.doc.cartKey !== key) {
      throw new CmsError("Checkout not found.", "NOT_FOUND");
    }
    if (paymentTarget === "checkout" && readCheckoutStripeTax(row.doc.stripeTaxCalculation)) {
      throw new CmsError("This checkout tax calculation requires Stripe payment.", "CONFLICT");
    }
    const reservation = readReservation(row.doc);
    const existingOrder =
      paymentTarget === "existing_order" ? await tx.getDocument(orderCollection.name, id) : null;
    const existingTarget =
      paymentTarget === "existing_order" && existingOrder && !existingOrder.deletedAt
        ? readExistingOrderPaymentTarget(name, existingOrder, row, {
            allowPaymentAttempt:
              row.doc.providerAttempt !== undefined && row.doc.providerAttempt !== null,
          })
        : undefined;
    if (paymentTarget === "existing_order" && !existingTarget) {
      throw new CmsError("This order is not eligible for payment.", "CONFLICT");
    }
    if (
      paymentTarget === "checkout" &&
      (reservation.paymentStatus !== "pending" ||
        reservation.reservationState !== "held" ||
        reservation.expiresAt <= Date.now() ||
        reservation.quote.payableAmount === undefined ||
        !reservation.quote.adjustments)
    ) {
      throw new CmsError("Review and confirm an active checkout.", "CONFLICT");
    }
    const email = existingTarget?.customerEmail ?? requestedEmail;
    if (!email) {
      throw new CmsError("This order is not eligible for payment.", "CONFLICT");
    }
    if (paymentTarget === "checkout") {
      await requireReservedSellingCountry(row.doc, tx);
      await assertCouponBillingEmail(reservation.couponCodes, email, tx);
    }
    const checkoutAmount = reservation.quote.payableAmount;
    const amount =
      existingTarget?.amount ??
      (checkoutAmount === undefined
        ? undefined
        : { amount: checkoutAmount, currency: reservation.quote.currency });
    if (!amount || amount.amount <= 0) {
      throw new CmsError("Checkout amount is unavailable.", "CONFLICT");
    }
    let marketplace;
    if (
      paymentTarget === "existing_order" &&
      (hasMarketplaceState(row.doc) || requirements.marketplace)
    ) {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
    if (paymentTarget === "checkout" && hasMarketplaceState(row.doc)) {
      if (!options.marketplace || !requirements.marketplace) {
        throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
      }
      try {
        if (providerId === "paystack") {
          const route = readPaystackMarketplaceRouting(row.doc, id, scope);
          marketplace = {
            allocation: {
              currency: route.currency,
              payableAmount: route.payableAmount,
              platformAmount: route.platformAmount,
              routing: "payment" as const,
              feeBearer: "platform" as const,
              sellers: route.sellers.map(({ sellerId, amount }) => ({ sellerId, amount })),
            },
            destinations: route.sellers.map(({ sellerId, recipientId }) => ({
              sellerId,
              subaccount: recipientId,
            })),
          };
        } else if (providerId === "flutterwave") {
          readFlutterwaveMarketplaceRouting(row.doc, id, scope);
        } else {
          throw new Error("Unsupported marketplace provider");
        }
      } catch {
        throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
      }
    } else if (paymentTarget === "checkout" && requirements.marketplace) {
      throw new CmsError("Marketplace payment routing is unavailable.", "NOT_CONFIGURED");
    }
    if (requirements.currency !== amount.currency) {
      throw new CmsError("Checkout currency is unsupported.", "CONFLICT");
    }
    const requestDigest = hash(
      JSON.stringify([
        providerId,
        scope,
        reference,
        paymentTarget,
        reservation.quote.version,
        amount.amount,
        amount.currency,
        successUrl,
        cancelUrl,
        email,
        requirements,
        marketplace ?? null,
      ]),
    );
    const current =
      empty.safeParse(row.doc.providerAttempt).success ||
      row.doc.providerAttempt === undefined ||
      row.doc.providerAttempt === null
        ? null
        : providerAttemptSchema.safeParse(row.doc.providerAttempt);
    if (current) {
      if (
        !current.success ||
        current.data.provider !== providerId ||
        current.data.reference !== reference ||
        current.data.digest !== requestDigest ||
        JSON.stringify(current.data.scope) !== JSON.stringify(scope) ||
        row.doc.providerReferenceKey !==
          providerCheckoutIdentityKey(providerId, scope, reference, "reference")
      ) {
        throw new CmsError("Checkout payment identity is inconsistent.", "CONFLICT");
      }
      assertProviderAttemptIdentity(row.doc, current.data);
      if (current.data.state === "ready" && current.data.url) {
        return { status: "ready" as const, url: current.data.url };
      }
      return { status: "unknown" as const };
    }
    if (
      hasProviderIdentity(row.doc.providerIdentity) ||
      row.doc.providerReferenceKey ||
      row.doc.providerSessionKey ||
      row.doc.stripeAccountId ||
      row.doc.stripeSessionId ||
      row.doc.stripeIdempotencyKey
    ) {
      throw new CmsError("Checkout already has a payment request.", "CONFLICT");
    }
    if (paymentTarget === "checkout") {
      await tx.getDocuments(
        productVariantCollection.name,
        reservation.quote.items.map((item) => item.variantId),
      );
      if (reservation.expiresAt <= Date.now()) {
        throw new CmsError("The checkout reservation expired.", "CONFLICT");
      }
    }
    const record = {
      provider: providerId,
      scope,
      reference,
      digest: requestDigest,
      customerEmail: email,
      state: "dispatching" as const,
    };
    return {
      status: "dispatch" as const,
      record,
      expectedRevision: z.int().positive().parse(row.doc._revision),
      changes: {
        ...row.doc,
        providerAttempt: record,
        providerIdentity: {
          provider: providerId,
          account: scope.account,
          environment: scope.environment,
          reference,
        },
        providerReferenceKey: providerCheckoutIdentityKey(
          providerId,
          scope,
          reference,
          "reference",
        ),
      },
      amount,
      marketplace,
    };
  });
  if (prepared.status !== "dispatch") {
    return prepared.status === "ready"
      ? { status: "ready" as const, checkoutId: id, url: prepared.url }
      : { status: "unknown" as const, checkoutId: id };
  }
  await commitDocument(checkoutAttemptCollection.name, id, prepared.changes, {
    ctx: context,
    actor: "tancommerce-provider-checkout",
    expectedRevision: prepared.expectedRevision,
    expectedPendingVersion: 0,
  });
  let outcome: Awaited<ReturnType<typeof submitHostedCheckoutOnce>> = {
    state: "unknown",
    reference,
  };
  try {
    if (options.registry.requireCheckout(scope, providerId, requirements) === provider) {
      outcome = await submitHostedCheckoutOnce(
        provider,
        {
          orderDraftId: id,
          customerEmail: email,
          amount: prepared.amount,
          successUrl,
          cancelUrl,
          idempotencyKey: reference,
        },
        requirements,
        prepared.marketplace,
      );
    }
  } catch {
    // A changed provider binding leaves the original persisted intent unresolved.
  }
  const result = await storage.transaction(async (tx) => {
    const row = await tx.getDocument(checkoutAttemptCollection.name, id);
    if (!row || row.deletedAt || row.doc.cartKey !== key) {
      throw new CmsError("Checkout not found.", "NOT_FOUND");
    }
    const current = providerAttemptSchema.safeParse(row.doc.providerAttempt);
    if (
      !current.success ||
      current.data.state !== "dispatching" ||
      current.data.digest !== prepared.record.digest ||
      current.data.reference !== reference ||
      row.doc.providerReferenceKey !==
        providerCheckoutIdentityKey(providerId, scope, reference, "reference")
    ) {
      throw new CmsError("Checkout payment identity changed.", "CONFLICT");
    }
    assertProviderAttemptIdentity(row.doc, current.data);
    const checkout = outcome.state === "created" ? outcome.checkout : null;
    const validSession =
      checkout?.sessionId === undefined ||
      z.string().min(1).max(256).safeParse(checkout.sessionId).success;
    const url = checkout?.url ? URL.parse(checkout.url) : null;
    const ready = Boolean(
      checkout &&
      validSession &&
      url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password,
    );
    const next =
      ready && checkout && url
        ? { ...current.data, state: "ready" as const, url: url.href }
        : { ...current.data, state: "unknown" as const };
    if (ready && checkout?.sessionId) {
      Object.assign(next, { session: checkout.sessionId });
    }
    const changes = { ...row.doc, providerAttempt: next };
    if (ready && checkout?.sessionId) {
      Object.assign(changes, {
        providerSessionKey: providerCheckoutIdentityKey(
          providerId,
          scope,
          checkout.sessionId,
          "session",
        ),
        providerIdentity: {
          provider: providerId,
          account: scope.account,
          environment: scope.environment,
          reference,
          session: checkout.sessionId,
        },
      });
    }
    const reservation = readReservation(row.doc);
    const existingOrder =
      paymentTarget === "existing_order" ? await tx.getDocument(orderCollection.name, id) : null;
    if (paymentTarget === "existing_order" && (!existingOrder || existingOrder.deletedAt)) {
      throw new CmsError("This order is not eligible for payment.", "CONFLICT");
    }
    if (paymentTarget === "existing_order") {
      readExistingOrderPaymentTarget(name, existingOrder!, row, { allowPaymentAttempt: true });
    }
    return {
      changes,
      expectedRevision: z.int().positive().parse(row.doc._revision),
      ready: Boolean(
        ready &&
        url &&
        (paymentTarget === "existing_order" ||
          (reservation.expiresAt > Date.now() &&
            reservation.paymentStatus === "pending" &&
            reservation.reservationState === "held")),
      ),
      url: url?.href,
    };
  });
  await commitDocument(checkoutAttemptCollection.name, id, result.changes, {
    ctx: context,
    actor: "tancommerce-provider-checkout",
    expectedRevision: result.expectedRevision,
    expectedPendingVersion: 0,
  });
  return result.ready && result.url
    ? { status: "ready" as const, checkoutId: id, url: result.url }
    : { status: "unknown" as const, checkoutId: id };
}

/** Start a server-priced hosted payment for an owned eligible offline order. */
export async function startExistingOrderPayment(
  name: string,
  owner: string,
  orderId: string,
  options: Options,
) {
  const id = idSchema.parse(orderId);
  const storage = await getCheckoutStorage();
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, id);
  if (!attempt || attempt.deletedAt || attempt.doc.cartKey !== cartId(name, owner)) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
  const order = await storage.getDocument(orderCollection.name, id);
  if (!order || order.deletedAt) {
    throw new CmsError("This order is not eligible for payment.", "CONFLICT");
  }
  const target = readExistingOrderPaymentTarget(name, order, attempt, {
    allowPaymentAttempt:
      attempt.doc.providerAttempt !== undefined && attempt.doc.providerAttempt !== null,
  });
  return startProviderCheckout(name, owner, id, options, target.customerEmail, "existing_order");
}

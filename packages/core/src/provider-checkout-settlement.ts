import { createHash } from "node:crypto";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { issueDownloadGrants } from "./download-grants.ts";
import { attachOrderCostSnapshot } from "./cogs.ts";
import { recordPaidStockException } from "./payment-exception.ts";
import { allocateStock } from "./checkout-settlement.ts";
import { clearConfirmedCart } from "./checkout-cart-completion.ts";
import {
  addBackorderedQuantities,
  getCheckoutStorage,
  readReservation,
  readStockReservations,
} from "./checkout-store.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { validatePaymentProviderScope } from "./payment-provider/registry.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { assertProviderAttemptIdentity, providerAttemptSchema } from "./provider-checkout-start.ts";
import {
  checkProviderEventClaim,
  checkpointProviderPaymentSettlement,
} from "./provider-event-work.ts";
import type { ProviderEventClaim } from "./provider-event-work.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { readExistingOrderPaymentTarget } from "./existing-order-payment.ts";
import {
  readFlutterwaveMarketplaceRouting,
  readPaystackMarketplaceRouting,
} from "./marketplace-onboarding.ts";
import { matchesPaystackSplitEvidence } from "./paystack-split-evidence.ts";

const context = systemContext("settle an independently verified provider payment");
const idSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const paymentIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const verifiedSchema = z.object({
  status: z.literal("verified_paid"),
  reference: z.string(),
  paymentId: paymentIdSchema,
  amount: z.object({ amount: z.int().positive(), currency: z.string().regex(/^[A-Z]{3}$/) }),
});

type Verification =
  | { status: "unresolved" }
  | {
      status: "verified_paid";
      reference: string;
      paymentId: string;
      amount: { amount: number; currency: string };
    };
type Input = {
  checkoutId: string;
  providerId: string;
  scope: PaymentProviderScope;
  verify: (input: {
    reference: string;
    amount: { amount: number; currency: string };
  }) => Promise<Verification>;
  eventClaim?: ProviderEventClaim;
};

/** Internal recovery boundary: verify must be bound to this trusted provider account. */
export async function reconcileProviderCheckout(input: Input): Promise<"paid" | "pending"> {
  const checkoutId = idSchema.parse(input.checkoutId);
  const providerId = z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .parse(input.providerId);
  const scope = validatePaymentProviderScope(input.scope);
  const verify = input.verify;
  const eventClaim = input.eventClaim
    ? { ...input.eventClaim, scope: validatePaymentProviderScope(input.eventClaim.scope) }
    : undefined;
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(checkoutAttemptCollection.name, checkoutId);
  if (!initial || initial.deletedAt) {
    return "pending";
  }
  const attempt = providerAttemptSchema.safeParse(initial.doc.providerAttempt);
  if (
    !attempt.success ||
    attempt.data.provider !== providerId ||
    JSON.stringify(attempt.data.scope) !== JSON.stringify(scope)
  ) {
    return "pending";
  }
  assertProviderAttemptIdentity(initial.doc, attempt.data);
  const reservation = readReservation(initial.doc);
  let paystackMarketplace: ReturnType<typeof readPaystackMarketplaceRouting> | undefined;
  let flutterwaveMarketplace: ReturnType<typeof readFlutterwaveMarketplaceRouting> | undefined;
  if (hasMarketplaceState(initial.doc)) {
    if (!eventClaim) {
      return "pending";
    }
    try {
      if (providerId === "paystack") {
        paystackMarketplace = readPaystackMarketplaceRouting(initial.doc, checkoutId, scope);
        if (
          !matchesPaystackSplitEvidence(
            paystackMarketplace,
            eventClaim.paystackSplitEvidence,
            attempt.data.reference,
          )
        ) {
          return "pending";
        }
      } else if (providerId === "flutterwave") {
        flutterwaveMarketplace = readFlutterwaveMarketplaceRouting(initial.doc, checkoutId, scope);
      } else {
        return "pending";
      }
    } catch {
      return "pending";
    }
  }
  const initialOrder = await storage.getDocument(orderCollection.name, checkoutId);
  let existingTarget: ReturnType<typeof readExistingOrderPaymentTarget> | undefined;
  if (initialOrder && !initialOrder.deletedAt) {
    if (reservation.paymentStatus === "pending") {
      try {
        const storeKey = z.string().min(1).parse(initial.doc.storeId);
        existingTarget = readExistingOrderPaymentTarget(storeKey, initialOrder, initial, {
          allowPaymentAttempt: true,
        });
      } catch {
        return "pending";
      }
    } else if (reservation.paymentStatus !== "paid") {
      return "pending";
    }
  }
  if (!existingTarget && reservation.quote.payableAmount === undefined) {
    return "pending";
  }
  const expected = {
    reference: attempt.data.reference,
    amount: existingTarget?.amount ?? {
      amount: reservation.quote.payableAmount!,
      currency: reservation.quote.currency,
    },
  };
  if (
    eventClaim &&
    (eventClaim.providerId !== providerId ||
      JSON.stringify(eventClaim.scope) !== JSON.stringify(scope) ||
      eventClaim.reference !== expected.reference)
  ) {
    return "pending";
  }
  let evidence: z.infer<typeof verifiedSchema>;
  try {
    const parsed = verifiedSchema.safeParse(
      await verify({ reference: expected.reference, amount: { ...expected.amount } }),
    );
    if (
      !parsed.success ||
      parsed.data.reference !== expected.reference ||
      parsed.data.amount.amount !== expected.amount.amount ||
      parsed.data.amount.currency !== expected.amount.currency ||
      (paystackMarketplace &&
        eventClaim &&
        !matchesPaystackSplitEvidence(
          paystackMarketplace,
          eventClaim.paystackSplitEvidence,
          expected.reference,
          parsed.data.paymentId,
        ))
    ) {
      return "pending";
    }
    evidence = parsed.data;
  } catch {
    return "pending";
  }
  const paymentKey = createHash("sha256")
    .update(JSON.stringify([providerId, scope.account, scope.environment, evidence.paymentId]))
    .digest("hex");
  return storage.transaction(async (tx) => {
    const row = await tx.getDocument(checkoutAttemptCollection.name, checkoutId);
    if (!row || row.deletedAt) {
      return "pending";
    }
    const current = providerAttemptSchema.safeParse(row.doc.providerAttempt);
    if (!current.success || JSON.stringify(current.data) !== JSON.stringify(attempt.data)) {
      return "pending";
    }
    assertProviderAttemptIdentity(row.doc, current.data);
    if (eventClaim && !(await checkProviderEventClaim(tx, eventClaim))) {
      return "pending";
    }
    const state = readReservation(row.doc);
    const previous = await tx.getDocument(orderCollection.name, checkoutId);
    if (
      state.quote.version !== reservation.quote.version ||
      state.quote.payableAmount !== expected.amount.amount ||
      state.quote.currency !== expected.amount.currency
    ) {
      return "pending";
    }
    if (paystackMarketplace) {
      try {
        const currentRoute = readPaystackMarketplaceRouting(row.doc, checkoutId, scope);
        if (
          JSON.stringify(currentRoute) !== JSON.stringify(paystackMarketplace) ||
          !eventClaim ||
          !matchesPaystackSplitEvidence(
            currentRoute,
            eventClaim.paystackSplitEvidence,
            expected.reference,
            evidence.paymentId,
          )
        ) {
          return "pending";
        }
      } catch {
        return "pending";
      }
    } else if (flutterwaveMarketplace) {
      try {
        const currentRoute = readFlutterwaveMarketplaceRouting(row.doc, checkoutId, scope);
        if (JSON.stringify(currentRoute) !== JSON.stringify(flutterwaveMarketplace)) {
          return "pending";
        }
      } catch {
        return "pending";
      }
    } else if (hasMarketplaceState(row.doc)) {
      return "pending";
    }
    if (state.paymentStatus === "paid") {
      const identity = z
        .object({
          provider: z.string(),
          account: z.string(),
          environment: z.enum(["test", "live"]),
          paymentId: z.string(),
        })
        .safeParse(previous?.doc.providerPaymentIdentity);
      const alreadySettled =
        previous &&
        !previous.deletedAt &&
        previous.doc.checkoutAttemptId === checkoutId &&
        hasCapturedOrderPayment(previous.doc.paymentStatus) &&
        previous.doc.amount === expected.amount.amount &&
        previous.doc.currency === expected.amount.currency &&
        previous.doc.providerPaymentKey === paymentKey &&
        identity.success &&
        identity.data.provider === providerId &&
        identity.data.account === scope.account &&
        identity.data.environment === scope.environment &&
        identity.data.paymentId === evidence.paymentId;
      if (!alreadySettled) {
        return "pending";
      }
      if (eventClaim && !(await checkpointProviderPaymentSettlement(tx, eventClaim, checkoutId))) {
        return "pending";
      }
      return "paid";
    }
    if (previous && existingTarget && state.paymentStatus === "pending") {
      const storeKey = z.string().min(1).safeParse(row.doc.storeId);
      if (!storeKey.success) {
        return "pending";
      }
      let currentTarget: ReturnType<typeof readExistingOrderPaymentTarget>;
      try {
        currentTarget = readExistingOrderPaymentTarget(storeKey.data, previous, row, {
          allowPaymentAttempt: true,
        });
      } catch {
        return "pending";
      }
      if (
        currentTarget.amount.amount !== expected.amount.amount ||
        currentTarget.amount.currency !== expected.amount.currency
      ) {
        return "pending";
      }
      const paidAt = new Date().toISOString();
      await commitDocument(
        orderCollection.name,
        checkoutId,
        {
          ...previous.doc,
          status: "processing",
          paymentStatus: "paid",
          paidAt,
          providerPaymentIdentity: {
            provider: providerId,
            account: scope.account,
            environment: scope.environment,
            paymentId: evidence.paymentId,
          },
          providerPaymentKey: paymentKey,
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-order-payment-settlement",
          expectedRevision: z.int().positive().parse(previous.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      if (state.downloadSnapshot?.length) {
        await issueDownloadGrants(tx, checkoutId, state.downloadSnapshot);
      }
      const effects = z.array(z.string()).safeParse(row.doc.completedEffects);
      await commitDocument(
        checkoutAttemptCollection.name,
        checkoutId,
        {
          ...row.doc,
          paymentStatus: "paid",
          reservationState: "consumed",
          completedEffects: [...new Set([...(effects.success ? effects.data : []), "payment"])],
        },
        {
          ctx: context,
          actor: "tancommerce-order-payment-settlement",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      if (eventClaim && !(await checkpointProviderPaymentSettlement(tx, eventClaim, checkoutId))) {
        throw new Error("Provider event settlement checkpoint lost its claim.");
      }
      return "paid";
    }
    if (previous || state.paymentStatus !== "pending") {
      return "pending";
    }
    const allocated = await allocateStock(
      tx,
      checkoutId,
      state.quote.items,
      readStockReservations(state),
    );
    const paidAt = new Date().toISOString();
    const order = {
      checkoutAttemptId: checkoutId,
      placedAt: state.placedAt ?? paidAt,
      paidAt,
      orderNumber: checkoutId,
      amount: expected.amount.amount,
      currency: expected.amount.currency,
      items: attachOrderCostSnapshot(
        addBackorderedQuantities(
          z
            .object({
              items: z.array(
                z
                  .object({ variantId: z.string(), quantity: z.int().positive().safe() })
                  .passthrough(),
              ),
            })
            .parse(row.doc.quote).items,
          allocated?.backorderedQuantities ?? new Map(),
        ),
        state.orderCostSnapshot,
        expected.amount.currency,
      ),
      ...(state.downloadSnapshot?.length ? { downloadSnapshot: state.downloadSnapshot } : null),
      pricingSnapshot: {
        currency: state.quote.currency,
        subtotal: state.quote.subtotal,
        adjustments: state.quote.adjustments,
        payableAmount: state.quote.payableAmount,
        ...(state.quote.coupon ? { coupon: state.quote.coupon } : null),
        ...(state.quote.coupons ? { coupons: state.quote.coupons } : null),
      },
      status: "paid",
      paymentStatus: "paid",
      fulfillmentStatus: allocated ? "ready" : "exception",
      providerPaymentIdentity: {
        provider: providerId,
        account: scope.account,
        environment: scope.environment,
        paymentId: evidence.paymentId,
      },
      providerPaymentKey: paymentKey,
      published: false,
    };
    if (state.customerNote) {
      Object.assign(order, { customerNote: state.customerNote });
    }
    if (attempt.data.customerEmail) {
      Object.assign(order, { customerEmail: attempt.data.customerEmail });
    }
    if (state.shopperKind) {
      Object.assign(order, { shopperKind: state.shopperKind });
    }
    if ((paystackMarketplace || flutterwaveMarketplace) && eventClaim) {
      Object.assign(order, { marketplaceSettlementEventId: eventClaim.eventId });
    }
    await commitDocument(orderCollection.name, checkoutId, order, {
      ctx: context,
      actor: "tancommerce-provider-settlement",
      expectedRevision: 0,
      expectedPendingVersion: 0,
    });
    await issueDownloadGrants(tx, checkoutId, state.downloadSnapshot ?? []);
    if (allocated) {
      await clearConfirmedCart(tx, row.doc);
    }
    if (!allocated) {
      await recordPaidStockException(tx, { orderId: checkoutId, provider: providerId });
    }
    const changes = {
      ...row.doc,
      paymentStatus: "paid",
      reservationState: allocated ? "consumed" : "released",
      completedEffects: [
        "payment",
        "order",
        "reservation",
        ...(allocated
          ? allocated.allocatedVariants.map((variantId) => `inventory:${variantId}`)
          : []),
      ],
    };
    if (!allocated) {
      Object.assign(changes, { releaseReason: "stock_unavailable" });
    }
    await commitDocument(checkoutAttemptCollection.name, checkoutId, changes, {
      ctx: context,
      actor: "tancommerce-provider-settlement",
      expectedRevision: z.int().positive().parse(row.doc._revision),
      expectedPendingVersion: 0,
    });
    if (eventClaim && !(await checkpointProviderPaymentSettlement(tx, eventClaim, checkoutId))) {
      throw new Error("Provider event settlement checkpoint lost its claim.");
    }
    return "paid";
  });
}

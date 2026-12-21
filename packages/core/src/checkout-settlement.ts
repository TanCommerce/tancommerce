import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { verifyCheckoutCapture } from "./checkout-capture.ts";
import type { StripeCheckoutClient } from "./checkout-capture.ts";
import {
  addBackorderedQuantities,
  getCheckoutStorage,
  readReservation,
  readStockReservations,
} from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  paymentConfirmationCollection,
  productVariantCollection,
} from "./collections/index.ts";
import type { StripeCheckoutNotice } from "./stripe-webhook.ts";
import { assertStripeIdentity } from "./payment-provider/stripe-identity.ts";
import { issueDownloadGrants } from "./download-grants.ts";
import { attachOrderCostSnapshot } from "./cogs.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { readStripeMarketplaceRouting } from "./marketplace-onboarding.ts";
import { recordPaidStockException, resolvePaidStockException } from "./payment-exception.ts";
import { requireRecoveryGuard } from "./recovery-guard.ts";
import type { RecoveryGuard } from "./recovery-guard.ts";
import {
  assertStripeEventIdentity,
  assertStripeEventMatches,
} from "./payment-provider/stripe-event-identity.ts";

const context = systemContext("settle a verified Stripe checkout");
const attempts = checkoutAttemptCollection.name;
const events = paymentConfirmationCollection.name;
const orders = orderCollection.name;
const variants = productVariantCollection.name;
const revision = z.int().positive();
const fulfillmentState = z.enum(["ready", "exception"]);
const marketplaceId = z.object({ scope: z.object({ marketplace: z.string() }) });
type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
type Reservation = ReturnType<typeof readReservation>;

function writeOptions(expectedRevision: number) {
  return { ctx: context, actor: "tancommerce-stripe", expectedRevision, expectedPendingVersion: 0 };
}

export async function allocateStock(
  tx: Transaction,
  checkoutId: string,
  items: Reservation["quote"]["items"],
  stockReservations: ReturnType<typeof readStockReservations> = [],
) {
  const requested = new Map<string, number>();
  for (const { variantId, quantity } of items) {
    requested.set(variantId, (requested.get(variantId) ?? 0) + quantity);
  }
  const ids = [...requested.keys()];
  const locked = await tx.getDocuments(variants, ids);
  if (locked.length !== ids.length || locked.some((row) => row.deletedAt)) {
    return null;
  }

  // Variant locks serialize this check with confirmation and Session launch.
  const stores = await tx.queryDocuments({
    collections: [attempts],
    where: [
      { field: "expiresAt", op: "gt", value: Date.now() },
      { field: "variantIds", op: "in", value: ids },
    ],
  });
  const held = new Map<string, number>();
  for (const row of stores.items) {
    if (row.id === checkoutId) {
      continue;
    }
    const reservation = readReservation(row.doc);
    if (reservation.reservationState !== "held") {
      continue;
    }
    for (const { variantId, reservedQuantity } of readStockReservations(reservation)) {
      held.set(variantId, (held.get(variantId) ?? 0) + reservedQuantity);
    }
  }
  const changes = [];
  const allocatedVariants: Array<string> = [];
  const backorderedQuantities = new Map<string, number>();
  const policies = new Map(
    stockReservations.map(({ variantId, backorders }) => [variantId, backorders]),
  );
  for (const row of locked) {
    if (row.doc.trackInventory === false) {
      continue;
    }
    if (row.doc.trackInventory !== undefined && row.doc.trackInventory !== true) {
      return null;
    }
    const inventory = z.int().nonnegative().safeParse(row.doc.inventory);
    const quantity = requested.get(row.id) ?? 0;
    if (!inventory.success) {
      return null;
    }
    const available = Math.max(0, inventory.data - (held.get(row.id) ?? 0));
    const policy = policies.get(row.id) ?? "no";
    if (available < quantity && policy === "no") {
      return null;
    }
    const allocatedQuantity = Math.min(quantity, available);
    const backorderedQuantity = quantity - allocatedQuantity;
    if (backorderedQuantity > 0) {
      backorderedQuantities.set(row.id, backorderedQuantity);
    }
    if (allocatedQuantity > 0) {
      allocatedVariants.push(row.id);
      changes.push({ row, inventory: inventory.data - allocatedQuantity });
    }
  }
  for (const { row, inventory } of changes) {
    await commitDocument(
      variants,
      row.id,
      { ...row.doc, inventory },
      writeOptions(revision.parse(row.doc._revision)),
    );
  }
  return { allocatedVariants, backorderedQuantities };
}

export async function settleStripeCheckout(
  eventId: string,
  notice: StripeCheckoutNotice,
  stripe: StripeCheckoutClient,
  recoveryGuard?: RecoveryGuard,
) {
  const storage = await getCheckoutStorage();
  const attemptId = notice.checkoutAttemptId;
  const initial = await storage.getDocument(attempts, attemptId);
  if (!initial || initial.deletedAt) {
    return "ignored";
  }
  let marketplace: ReturnType<typeof readStripeMarketplaceRouting> | undefined;
  if (hasMarketplaceState(initial.doc)) {
    try {
      const routing = marketplaceId.parse(initial.doc.marketplaceRouting);
      marketplace = readStripeMarketplaceRouting(initial.doc, attemptId, {
        marketplace: routing.scope.marketplace,
        account: notice.stripeAccountId,
        environment: notice.livemode ? "live" : "test",
      });
    } catch {
      return "pending";
    }
  }
  assertStripeIdentity(initial.doc);
  const { quote } = readReservation(initial.doc);
  if (quote.payableAmount === undefined) {
    return "pending";
  }
  const amount = quote.payableAmount;
  const outcome = notice.outcome;
  const evidence =
    outcome !== "pending" && initial.doc.paymentStatus !== "paid"
      ? await verifyCheckoutCapture(
          stripe,
          notice,
          amount,
          quote.currency,
          marketplace?.transferGroup,
        )
      : null;

  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument(attempts, attemptId);
    const event = await tx.getDocument(events, eventId);
    if (!attempt || attempt.deletedAt || !event || event.deletedAt) {
      return "ignored";
    }
    await requireRecoveryGuard(recoveryGuard, tx, attemptId);
    assertStripeIdentity(attempt.doc);
    assertStripeEventIdentity(event.doc, eventId);
    if (event.doc.processingState === "ignored" || event.doc.processingState === "processed") {
      return event.doc.processingState;
    }
    assertStripeEventMatches(event.doc, notice);
    const reservation = readReservation(attempt.doc);
    if (marketplace) {
      try {
        const current = readStripeMarketplaceRouting(attempt.doc, attemptId, marketplace.scope);
        if (JSON.stringify(current) !== JSON.stringify(marketplace)) {
          return "pending";
        }
      } catch {
        return "pending";
      }
    } else if (hasMarketplaceState(attempt.doc)) {
      return "pending";
    }
    if (
      event.doc.processingState !== "pending" ||
      attempt.doc.stripeAccountId !== notice.stripeAccountId ||
      attempt.doc.stripeSessionId !== notice.stripeSessionId ||
      reservation.quote.version !== quote.version
    ) {
      return "pending";
    }
    const state =
      evidence?.state === "pending" || evidence?.state === "ignored" ? evidence.state : "processed";
    if (state === "processed" && reservation.paymentStatus !== "paid") {
      if (evidence?.state === "captured") {
        const allocated = await allocateStock(
          tx,
          attemptId,
          reservation.quote.items,
          readStockReservations(reservation),
        );
        const order = {
          checkoutAttemptId: attemptId,
          placedAt: reservation.placedAt ?? new Date().toISOString(),
          orderNumber: attemptId,
          stripePaymentIntentId: evidence.intentId,
          amount,
          currency: quote.currency,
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
                .parse(attempt.doc.quote).items,
              allocated?.backorderedQuantities ?? new Map(),
            ),
            reservation.orderCostSnapshot,
            quote.currency,
          ),
          ...(reservation.downloadSnapshot?.length
            ? { downloadSnapshot: reservation.downloadSnapshot }
            : null),
          pricingSnapshot: {
            currency: reservation.quote.currency,
            subtotal: reservation.quote.subtotal,
            adjustments: reservation.quote.adjustments,
            payableAmount: reservation.quote.payableAmount,
            ...(reservation.quote.coupon ? { coupon: reservation.quote.coupon } : null),
            ...(reservation.quote.coupons ? { coupons: reservation.quote.coupons } : null),
          },
          status: "paid",
          paymentStatus: "paid",
          fulfillmentStatus: allocated ? "ready" : "exception",
          published: false,
        };
        if (evidence.email) {
          Object.assign(order, { customerEmail: evidence.email });
        }
        if (reservation.shopperKind) {
          Object.assign(order, { shopperKind: reservation.shopperKind });
        }
        await commitDocument(orders, attemptId, order, writeOptions(0));
        await issueDownloadGrants(tx, attemptId, reservation.downloadSnapshot ?? []);
        if (!allocated) {
          await recordPaidStockException(tx, { orderId: attemptId, provider: "stripe" });
        }
        const disposition = allocated ? {} : { releaseReason: "stock_unavailable" };
        await commitDocument(
          attempts,
          attemptId,
          {
            ...attempt.doc,
            ...disposition,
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
          },
          writeOptions(revision.parse(attempt.doc._revision)),
        );
      } else if (
        evidence?.state === "verified" &&
        (outcome === "failed" || outcome === "expired")
      ) {
        await commitDocument(
          attempts,
          attemptId,
          {
            ...attempt.doc,
            paymentStatus: outcome,
            reservationState: "released",
            releaseReason: outcome === "failed" ? "definitive_failure" : "stripe_expiry",
            completedEffects: ["payment", "reservation"],
          },
          writeOptions(revision.parse(attempt.doc._revision)),
        );
      }
    }
    const updatedEvent = { ...event.doc, processingState: state };
    if (evidence?.state === "captured") {
      Object.assign(updatedEvent, { stripePaymentIntentId: evidence.intentId });
    }
    if (evidence && "diagnostic" in evidence) {
      Object.assign(updatedEvent, { diagnostic: evidence.diagnostic });
    }
    await commitDocument(
      events,
      eventId,
      updatedEvent,
      writeOptions(revision.parse(event.doc._revision)),
    );
    return state;
  });
}

export async function retryFulfillment(id: string, recoveryGuard?: RecoveryGuard) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument(attempts, id);
    const order = await tx.getDocument(orders, id);
    if (
      !order ||
      order.deletedAt ||
      !attempt ||
      attempt.deletedAt ||
      order.doc.checkoutAttemptId !== id
    ) {
      throw new CmsError("Paid order not found.", "NOT_FOUND");
    }
    await requireRecoveryGuard(recoveryGuard, tx, id);
    if (order.doc.paymentStatus !== "paid" || attempt.doc.paymentStatus !== "paid") {
      throw new CmsError("Paid order not found.", "NOT_FOUND");
    }
    const state = fulfillmentState.parse(order.doc.fulfillmentStatus);
    if (state === "ready") {
      return state;
    }
    const items = z
      .array(z.object({ variantId: z.string(), quantity: z.int().positive() }))
      .nonempty()
      .parse(order.doc.items);
    const reservation = readReservation(attempt.doc);
    const allocated = await allocateStock(tx, id, items, readStockReservations(reservation));
    if (!allocated) {
      return state;
    }
    await commitDocument(
      orders,
      id,
      { ...order.doc, fulfillmentStatus: "ready" },
      writeOptions(revision.parse(order.doc._revision)),
    );
    await resolvePaidStockException(tx, id);
    await commitDocument(
      attempts,
      id,
      {
        ...attempt.doc,
        reservationState: "consumed",
        completedEffects: [
          "payment",
          "order",
          "reservation",
          ...allocated.allocatedVariants.map((variantId) => `inventory:${variantId}`),
        ],
      },
      writeOptions(revision.parse(attempt.doc._revision)),
    );
    return "ready" as const;
  });
}

export async function getCheckoutStatus(
  name: string,
  id: string,
  owner: string | null,
  staff: boolean,
) {
  const storage = await getCheckoutStorage();
  // One read snapshot keeps status and order visibility consistent during settlement.
  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument(attempts, id);
    if (
      !attempt ||
      attempt.deletedAt ||
      (!staff && (!owner || attempt.doc.cartKey !== cartId(name, owner)))
    ) {
      throw new CmsError("Checkout not found.", "NOT_FOUND");
    }
    const { paymentStatus } = readReservation(attempt.doc);
    const order =
      paymentStatus === "paid" || paymentStatus === "no_payment_required"
        ? await tx.getDocument(orders, id)
        : null;
    const orderPaymentStatus = order
      ? z
          .enum(["paid", "partially_refunded", "refunded", "no_payment_required"])
          .parse(order.doc.paymentStatus)
      : null;
    return {
      checkoutId: id,
      paymentStatus: orderPaymentStatus ?? paymentStatus,
      orderId: order?.id ?? null,
      fulfillmentStatus: order ? fulfillmentState.parse(order.doc.fulfillmentStatus) : null,
    };
  });
}

import { CmsError } from "@tanstack/cms-core";
import { enqueueEvent, kickDispatch } from "@tanstack/cms-core/server";
import { readCheckoutStripeTax, stripeTaxSettlementEvent } from "./stripe-tax-settlement.ts";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { verifyCheckoutCapture } from "./checkout-capture.ts";
import type { StripeCaptureReader } from "./checkout-capture.ts";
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
  productCollection,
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
import { putTransactionalDocument } from "./transactional-document.ts";
import { clearConfirmedCart } from "./checkout-cart-completion.ts";
import { allocateStockPools } from "./stock-pool-allocation.ts";

const attempts = checkoutAttemptCollection.name;
const events = paymentConfirmationCollection.name;
const orders = orderCollection.name;
const variants = productVariantCollection.name;
const revision = z.int().positive();
const fulfillmentState = z.enum(["ready", "exception"]);
const marketplaceId = z.object({ scope: z.object({ marketplace: z.string() }) });
type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
type Reservation = ReturnType<typeof readReservation>;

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
  const shared = new Map(
    stockReservations.flatMap(({ variantId, stockProductId }) =>
      stockProductId ? [[variantId, stockProductId] as const] : [],
    ),
  );
  const productIds = [...new Set(shared.values())];
  const products = await tx.getDocuments(productCollection.name, productIds);
  if (products.length !== productIds.length || products.some((row) => row.deletedAt)) {
    return null;
  }

  // Variant and product locks serialize settlement with checkout confirmation.
  const stores = await tx.queryDocuments({
    collections: [attempts],
    where: [
      { field: "expiresAt", op: "gt", value: Date.now() },
      {
        or: [
          { field: "variantIds", op: "in", value: ids },
          ...(productIds.length
            ? [{ field: "stockProductIds", op: "in" as const, value: productIds }]
            : []),
        ],
      },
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
    for (const { variantId, stockProductId, reservedQuantity } of readStockReservations(
      reservation,
    )) {
      const key = stockProductId ? "product:" + stockProductId : "variant:" + variantId;
      held.set(key, (held.get(key) ?? 0) + reservedQuantity);
    }
  }
  const changes = new Map<
    string,
    {
      row: (typeof locked)[number];
      collection: string;
      field: "inventory" | "sharedStockQuantity";
      quantity: number;
    }
  >();
  const policies = new Map(
    stockReservations.map(({ variantId, backorders }) => [variantId, backorders]),
  );
  const requests = [];
  for (const variant of locked) {
    const productId = shared.get(variant.id);
    const product = productId ? products.find((row) => row.id === productId) : undefined;
    if (
      productId
        ? !product ||
          variant.doc.product !== productId ||
          variant.doc.stockSource !== "product" ||
          product.doc.productType !== "variable" ||
          product.doc.sharedStockEnabled !== true
        : variant.doc.stockSource !== undefined && variant.doc.stockSource !== "variant"
    ) {
      return null;
    }
    if (!product && variant.doc.trackInventory === false) {
      continue;
    }
    if (
      !product &&
      variant.doc.trackInventory !== undefined &&
      variant.doc.trackInventory !== true
    ) {
      return null;
    }
    const row = product ?? variant;
    const field = product ? "sharedStockQuantity" : "inventory";
    const inventory = z.int().nonnegative().safe().safeParse(row.doc[field]);
    if (!inventory.success) {
      return null;
    }
    const key = product ? "product:" + product.id : "variant:" + variant.id;
    requests.push({
      variantId: variant.id,
      stockKey: key,
      quantity: requested.get(variant.id) ?? 0,
      available: Math.max(0, inventory.data - (held.get(key) ?? 0)),
      backorders: policies.get(variant.id) ?? "no",
    });
    changes.set(key, {
      row,
      collection: product ? productCollection.name : variants,
      field,
      quantity: 0,
    });
  }
  const allocations = allocateStockPools(requests);
  if (!allocations) {
    return null;
  }
  const allocatedVariants: Array<string> = [];
  const backorderedQuantities = new Map<string, number>();
  for (const { variantId, reservedQuantity, backorderedQuantity } of allocations) {
    if (backorderedQuantity > 0) {
      backorderedQuantities.set(variantId, backorderedQuantity);
    }
    if (reservedQuantity > 0) {
      allocatedVariants.push(variantId);
      const key = requests.find((request) => request.variantId === variantId)?.stockKey;
      const change = key ? changes.get(key) : undefined;
      if (!change) {
        return null;
      }
      change.quantity += reservedQuantity;
    }
  }
  for (const { row, collection, field, quantity } of changes.values()) {
    if (!quantity) {
      continue;
    }
    const updated = await putTransactionalDocument({
      tx,
      collection,
      id: row.id,
      title: typeof row.doc.sku === "string" ? row.doc.sku : row.id,
      existing: row,
      expectedRevision: revision.parse(row.doc._revision),
      document: { ...row.doc, [field]: Number(row.doc[field]) - quantity },
    });
    if (collection === productCollection.name) {
      const eventId = await enqueueEvent(tx, {
        type: "document.updated",
        collection,
        documentId: row.id,
        actor: "tancommerce-checkout",
        occurredAt: new Date().toISOString(),
        payload: updated,
        previous: row.doc,
        changedFields: [field],
      });
      if (!eventId) {
        throw new CmsError("Shared stock events require durable event delivery.", "NOT_CONFIGURED");
      }
    }
  }
  return { allocatedVariants, backorderedQuantities };
}

export async function settleStripeCheckout(
  eventId: string,
  notice: StripeCheckoutNotice,
  stripe: StripeCaptureReader,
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

  let taxQueued = false;
  const result = await storage.transaction(async (tx) => {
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
        const preexistingOrder = await tx.getDocument(orders, attemptId);
        if (preexistingOrder && !preexistingOrder.deletedAt) {
          let targetAmount: { amount: number; currency: string };
          try {
            const { readExistingOrderPaymentTarget } = await import("./existing-order-payment.ts");
            const target = readExistingOrderPaymentTarget(
              z.string().min(1).parse(attempt.doc.storeId),
              preexistingOrder,
              attempt,
              { allowPaymentAttempt: true },
            );
            targetAmount = target.amount;
          } catch {
            return "pending";
          }
          if (targetAmount.amount !== amount || targetAmount.currency !== quote.currency) {
            return "pending";
          }
          const paidAt = notice.stripePaidEventAt ?? new Date().toISOString();
          const paidOrder = {
            ...preexistingOrder.doc,
            offlinePayment: null,
            offlineStoreKey: "",
          };
          await putTransactionalDocument({
            tx,
            collection: orders,
            id: attemptId,
            title:
              typeof preexistingOrder.doc.orderNumber === "string"
                ? preexistingOrder.doc.orderNumber
                : attemptId,
            existing: preexistingOrder,
            expectedRevision: revision.parse(preexistingOrder.doc._revision),
            document: {
              ...paidOrder,
              status: "processing",
              paymentStatus: "paid",
              paidAt,
              stripePaymentIntentId: evidence.intentId,
              published: false,
            },
          });
          await issueDownloadGrants(tx, attemptId, reservation.downloadSnapshot ?? []);
          await putTransactionalDocument({
            tx,
            collection: attempts,
            id: attemptId,
            title: typeof attempt.doc.cartKey === "string" ? attempt.doc.cartKey : attemptId,
            existing: attempt,
            expectedRevision: revision.parse(attempt.doc._revision),
            document: {
              ...attempt.doc,
              paymentStatus: "paid",
              reservationState: "consumed",
              completedEffects: [
                ...new Set([
                  "payment",
                  ...(z.array(z.string()).safeParse(attempt.doc.completedEffects).data ?? []),
                ]),
              ],
            },
          });
          return "processed";
        }
        const allocated = await allocateStock(
          tx,
          attemptId,
          reservation.quote.items,
          readStockReservations(reservation),
        );
        const placedAt = reservation.placedAt ? Date.parse(reservation.placedAt) : 0;
        const eventAt = notice.stripePaidEventAt
          ? Date.parse(notice.stripePaidEventAt)
          : Number.NaN;
        // Stripe records whole seconds, so a payment can share the placement second.
        const paidAt =
          eventAt >= Math.floor(placedAt / 1000) * 1000
            ? new Date(Math.max(placedAt, eventAt)).toISOString()
            : new Date().toISOString();
        const order = {
          checkoutAttemptId: attemptId,
          placedAt: reservation.placedAt ?? paidAt,
          paidAt,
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
        if (reservation.customerNote) {
          Object.assign(order, { customerNote: reservation.customerNote });
        }
        if (evidence.email) {
          Object.assign(order, { customerEmail: evidence.email });
        }
        if (reservation.shopperKind) {
          Object.assign(order, { shopperKind: reservation.shopperKind });
        }
        const existingOrder = await tx.getDocument(orders, attemptId);
        await putTransactionalDocument({
          tx,
          collection: orders,
          id: attemptId,
          title: attemptId,
          existing: existingOrder,
          expectedRevision: 0,
          document: order,
        });
        const taxCalculation = readCheckoutStripeTax(attempt.doc.stripeTaxCalculation);
        if (taxCalculation) {
          const queued = await enqueueEvent(tx, {
            type: stripeTaxSettlementEvent,
            documentId: attemptId,
            actor: "tancommerce-stripe-tax",
            occurredAt: new Date().toISOString(),
            payload: { checkoutId: attemptId },
          });
          if (!queued) {
            throw new Error("The Stripe Tax settlement outbox is unavailable.");
          }
          taxQueued = true;
        }
        await issueDownloadGrants(tx, attemptId, reservation.downloadSnapshot ?? []);
        if (allocated) {
          await clearConfirmedCart(tx, attempt.doc);
        }
        if (!allocated) {
          await recordPaidStockException(tx, { orderId: attemptId, provider: "stripe" });
        }
        const disposition = allocated ? {} : { releaseReason: "stock_unavailable" };
        await putTransactionalDocument({
          tx,
          collection: attempts,
          id: attemptId,
          title: typeof attempt.doc.cartKey === "string" ? attempt.doc.cartKey : attemptId,
          existing: attempt,
          expectedRevision: revision.parse(attempt.doc._revision),
          document: {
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
        });
      } else if (
        evidence?.state === "verified" &&
        (outcome === "failed" || outcome === "expired")
      ) {
        await putTransactionalDocument({
          tx,
          collection: attempts,
          id: attemptId,
          title: typeof attempt.doc.cartKey === "string" ? attempt.doc.cartKey : attemptId,
          existing: attempt,
          expectedRevision: revision.parse(attempt.doc._revision),
          document: {
            ...attempt.doc,
            paymentStatus: outcome,
            reservationState: "released",
            releaseReason: outcome === "failed" ? "definitive_failure" : "stripe_expiry",
            completedEffects: ["payment", "reservation"],
          },
        });
      }
    }
    const updatedEvent = { ...event.doc, processingState: state };
    if (evidence?.state === "captured") {
      Object.assign(updatedEvent, { stripePaymentIntentId: evidence.intentId });
    }
    if (evidence && "diagnostic" in evidence) {
      Object.assign(updatedEvent, { diagnostic: evidence.diagnostic });
    }
    await putTransactionalDocument({
      tx,
      collection: events,
      id: eventId,
      title: typeof event.doc.stripeEventId === "string" ? event.doc.stripeEventId : eventId,
      existing: event,
      expectedRevision: revision.parse(event.doc._revision),
      document: updatedEvent,
    });
    return state;
  });
  if (taxQueued) {
    kickDispatch();
  }
  return result;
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
    await putTransactionalDocument({
      tx,
      collection: orders,
      id,
      title: typeof order.doc.orderNumber === "string" ? order.doc.orderNumber : id,
      existing: order,
      expectedRevision: revision.parse(order.doc._revision),
      document: { ...order.doc, fulfillmentStatus: "ready" },
    });
    await resolvePaidStockException(tx, id);
    await putTransactionalDocument({
      tx,
      collection: attempts,
      id,
      title: typeof attempt.doc.cartKey === "string" ? attempt.doc.cartKey : id,
      existing: attempt,
      expectedRevision: revision.parse(attempt.doc._revision),
      document: {
        ...attempt.doc,
        reservationState: "consumed",
        completedEffects: [
          "payment",
          "order",
          "reservation",
          ...allocated.allocatedVariants.map((variantId) => `inventory:${variantId}`),
        ],
      },
    });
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

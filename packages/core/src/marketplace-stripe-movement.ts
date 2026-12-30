import { createHash, randomBytes } from "node:crypto";
import Stripe from "stripe";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { canFulfillPaidOrder, hasCapturedOrderPayment } from "./order-payment-state.ts";
import {
  checkoutAttemptCollection,
  marketplaceRefundLedgerCollection,
  marketplaceSellerMovementCollection,
  orderCollection,
} from "./collections/index.ts";
import { claimMarketplaceDispatchInTransaction } from "./marketplace-fulfillment.ts";
import {
  checkStripeSellerAssociation,
  readStripeMarketplaceRouting,
} from "./marketplace-onboarding.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";
import { marketplaceRefundLedgerSchema } from "./marketplace-refund-reservation.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { assertStripeIdentity, hasProviderIdentity } from "./payment-provider/stripe-identity.ts";
import { submitStripeTransferOnce } from "./payment-provider/stripe-transfer-submit.ts";
import { findStripeTransfer } from "./payment-provider/stripe-transfer.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  marketplace: id,
  account: id,
  environment: z.enum(["test", "live"]),
});
const movementSchema = z
  .strictObject({
    movementId: z.string().regex(/^movement-[a-f0-9]{64}$/),
    orderId: id,
    checkoutId: id,
    sellerId: id,
    scope: scopeSchema,
    recipientId: id,
    country: z.string().regex(/^[A-Z]{2}$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amount: z.int().positive(),
    paymentIntentId: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
    paymentAmount: z.int().positive(),
    transferGroup: z.string().regex(/^order-[a-f0-9]{64}$/),
    subjectHash: z.string(),
    proofHash: z.string(),
    routingDigest: z.string().regex(/^[a-f0-9]{64}$/),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
    state: z.enum(["claimed", "dispatching", "submitted", "unknown", "not_started"]),
    sourceChargeId: z
      .string()
      .regex(/^ch_[a-zA-Z0-9]+$/)
      .optional(),
    providerTransferId: z
      .string()
      .regex(/^tr_[a-zA-Z0-9]+$/)
      .optional(),
    observedReversedAmount: z.int().nonnegative().optional(),
    reversalObservedAt: z.int().positive().optional(),
    createdAt: z.int().nonnegative(),
    updatedAt: z.int().nonnegative(),
  })
  .superRefine((movement, ctx) => {
    const hasAmount = movement.observedReversedAmount !== undefined;
    const hasTime = movement.reversalObservedAt !== undefined;
    if (
      hasAmount !== hasTime ||
      (hasAmount &&
        (movement.state !== "submitted" ||
          !movement.providerTransferId ||
          movement.observedReversedAmount! > movement.amount))
    ) {
      ctx.addIssue({ code: "custom", message: "Invalid transfer reversal observation" });
    }
  });
function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function movementId(orderId: string, sellerId: string) {
  return `movement-${hash(JSON.stringify([orderId, sellerId]))}`;
}

/** Private projection after the caller has authorized this seller and locked the paid order. */
export async function readStripeSellerTransferObservation(value: {
  transaction: StorageOps;
  orderId: string;
  checkoutId: string;
  sellerId: string;
  marketplaceId: string;
  amount: number;
  currency: string;
  attempt: NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>["doc"];
  order: NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>["doc"];
}) {
  const identity = z
    .object({ provider: z.literal("stripe"), account: id, environment: z.enum(["test", "live"]) })
    .safeParse(value.attempt.providerIdentity);
  if (!identity.success) {
    return null;
  }
  assertStripeIdentity(value.attempt);
  const scope = {
    marketplace: value.marketplaceId,
    account: identity.data.account,
    environment: identity.data.environment,
  };
  const route = readStripeMarketplaceRouting(value.attempt, value.checkoutId, scope);
  const seller = route.sellers.find((entry) => entry.sellerId === value.sellerId);
  const key = movementId(value.orderId, value.sellerId);
  const row = await value.transaction.getDocument(marketplaceSellerMovementCollection.name, key);
  if (!seller && value.amount === 0 && route.currency === value.currency) {
    if (row) {
      throw new Error("Seller transfer identity is inconsistent");
    }
    return { status: "no_recorded_transfer" as const };
  }
  if (!seller || seller.amount !== value.amount || route.currency !== value.currency) {
    throw new Error("Seller transfer identity is inconsistent");
  }
  if (!row) {
    return { status: "no_recorded_transfer" as const };
  }
  const parsed = movementSchema.safeParse(row.doc.movement);
  if (row.deletedAt || !parsed.success) {
    throw new Error("Seller transfer is unavailable");
  }
  const movement = parsed.data;
  if (
    movement.movementId !== key ||
    movement.orderId !== value.orderId ||
    movement.checkoutId !== value.checkoutId ||
    movement.sellerId !== value.sellerId ||
    JSON.stringify(movement.scope) !== JSON.stringify(scope) ||
    movement.recipientId !== seller.recipientId ||
    movement.amount !== seller.amount ||
    movement.currency !== value.currency ||
    movement.paymentIntentId !== value.order.stripePaymentIntentId ||
    movement.paymentAmount !== value.order.amount ||
    movement.subjectHash !== seller.subjectHash ||
    movement.proofHash !== seller.proofHash ||
    movement.transferGroup !== route.transferGroup ||
    movement.routingDigest !== hash(JSON.stringify(value.attempt.marketplaceRouting))
  ) {
    throw new Error("Seller transfer identity is inconsistent");
  }
  if (movement.state === "submitted") {
    if (!movement.providerTransferId || !movement.sourceChargeId) {
      throw new Error("Seller transfer evidence is unavailable");
    }
    return {
      status: "transfer_observed" as const,
      ...(movement.observedReversedAmount !== undefined && {
        amountReversed: movement.observedReversedAmount,
        observedAt: movement.reversalObservedAt,
      }),
    };
  }
  return {
    status:
      movement.state === "dispatching" || movement.state === "unknown"
        ? ("unconfirmed" as const)
        : ("not_submitted" as const),
  };
}

/** Private recovery proof. The caller must independently authorize the refund association. */
export async function readStripeSellerRecoveryTransfer(
  value: Parameters<typeof readStripeSellerTransferObservation>[0],
) {
  const observation = await readStripeSellerTransferObservation(value);
  if (observation?.status !== "transfer_observed") {
    return null;
  }
  const key = movementId(value.orderId, value.sellerId);
  const row = await value.transaction.getDocument(marketplaceSellerMovementCollection.name, key);
  const parsed = movementSchema.safeParse(row?.doc.movement);
  if (!row || row.deletedAt || !parsed.success) {
    return null;
  }
  const movement = parsed.data;
  if (movement.state !== "submitted" || !movement.providerTransferId || !movement.sourceChargeId) {
    return null;
  }
  return {
    scope: movement.scope,
    transferId: movement.providerTransferId,
    recipientId: movement.recipientId,
    sourceChargeId: movement.sourceChargeId,
    movementId: movement.movementId,
    transferGroup: movement.transferGroup,
    amount: movement.amount,
    currency: movement.currency,
  };
}

/** Internal worker boundary. Caller must authorize the worker and lock its host subject mapping. */
export async function claimStripeSellerMovement(value: {
  orderId: string;
  sellerId: string;
  scope: PaymentProviderScope;
  resolveSellerSubject: (input: {
    transaction: StorageOps;
    marketplaceId: string;
    sellerId: string;
  }) => Promise<string | null>;
}): Promise<
  | { status: "ineligible" | "needs_reconciliation" }
  | { status: "claimed"; movementId: string; token: string }
> {
  const orderId = id.safeParse(value.orderId);
  const sellerId = id.safeParse(value.sellerId);
  const scope = scopeSchema.safeParse(value.scope);
  const resolveSellerSubject = value.resolveSellerSubject;
  if (
    !orderId.success ||
    !sellerId.success ||
    !scope.success ||
    typeof resolveSellerSubject !== "function"
  ) {
    return { status: "ineligible" };
  }
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, orderId.data);
  const checkoutId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !checkoutId.success) {
    return { status: "ineligible" };
  }
  try {
    return await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, checkoutId.data);
      const order = await tx.getDocument(orderCollection.name, orderId.data);
      if (
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        order.doc.checkoutAttemptId !== checkoutId.data ||
        attempt.doc.paymentStatus !== "paid" ||
        !canFulfillPaidOrder(order.doc.paymentStatus)
      ) {
        return { status: "ineligible" as const };
      }
      const route = readStripeMarketplaceRouting(attempt.doc, checkoutId.data, scope.data);
      const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
      assertStripeIdentity(attempt.doc);
      const seller = route.sellers.find((item) => item.sellerId === sellerId.data);
      const paymentIntentId = z
        .string()
        .regex(/^pi_[a-zA-Z0-9_]+$/)
        .safeParse(order.doc.stripePaymentIntentId);
      if (
        !seller ||
        !paymentIntentId.success ||
        order.doc.amount !== allocation.payableAmount ||
        order.doc.currency !== allocation.currency ||
        attempt.doc.stripeAccountId !== scope.data.account ||
        !hasProviderIdentity(attempt.doc.providerIdentity) ||
        !attempt.doc.providerReferenceKey ||
        !attempt.doc.providerSessionKey ||
        !attempt.doc.stripeSessionId
      ) {
        return { status: "ineligible" as const };
      }
      const subject = await resolveSellerSubject({
        transaction: tx,
        marketplaceId: scope.data.marketplace,
        sellerId: sellerId.data,
      });
      if (
        !subject ||
        !(await checkStripeSellerAssociation(tx, {
          scope: scope.data,
          sellerId: sellerId.data,
          sellerSubject: subject,
          currency: route.currency,
          recipientId: seller.recipientId,
          country: seller.country,
          subjectHash: seller.subjectHash,
          proofHash: seller.proofHash,
        }))
      ) {
        return { status: "ineligible" as const };
      }
      const movement = movementId(orderId.data, sellerId.data);
      const prior = await tx.getDocument(marketplaceSellerMovementCollection.name, movement);
      if (prior) {
        return { status: "needs_reconciliation" as const };
      }
      const refundRow = await tx.getDocument(
        marketplaceRefundLedgerCollection.name,
        `refund-ledger-${hash(orderId.data)}`,
      );
      if (refundRow) {
        const ledger = marketplaceRefundLedgerSchema.safeParse(refundRow.doc.ledger);
        if (
          refundRow.deletedAt ||
          refundRow.doc.orderId !== orderId.data ||
          !ledger.success ||
          ledger.data.orderId !== orderId.data ||
          ledger.data.entries.some(
            (entry) =>
              entry.allocation.units.some((unit) => unit.sellerId === sellerId.data) ||
              entry.allocation.sellers.some((item) => item.sellerId === sellerId.data),
          )
        ) {
          return { status: "ineligible" as const };
        }
      }
      if (allocation.routing === "fulfillment") {
        const fulfillment = await claimMarketplaceDispatchInTransaction(tx, {
          orderId: orderId.data,
          sellerId: sellerId.data,
        });
        if (fulfillment.status === "already_claimed") {
          return { status: "needs_reconciliation" as const };
        }
        if (fulfillment.status !== "claimed") {
          return { status: "ineligible" as const };
        }
        if (fulfillment.movementId !== movement) {
          throw new Error("Movement identity is inconsistent");
        }
      }
      const token = randomBytes(32).toString("hex");
      const now = Date.now();
      await putTransactionalDocument({
        tx,
        collection: marketplaceSellerMovementCollection.name,
        id: movement,
        title: movement,
        existing: null,
        expectedRevision: 0,
        document: {
          movement: {
            movementId: movement,
            orderId: orderId.data,
            checkoutId: checkoutId.data,
            sellerId: sellerId.data,
            scope: scope.data,
            recipientId: seller.recipientId,
            country: seller.country,
            currency: route.currency,
            amount: seller.amount,
            paymentIntentId: paymentIntentId.data,
            paymentAmount: allocation.payableAmount,
            transferGroup: route.transferGroup,
            subjectHash: seller.subjectHash,
            proofHash: seller.proofHash,
            routingDigest: hash(JSON.stringify(attempt.doc.marketplaceRouting)),
            tokenHash: hash(token),
            state: "claimed",
            createdAt: now,
            updatedAt: now,
          },
          published: false,
        },
      });
      await appendMarketplaceAudit(
        tx,
        {
          marketplaceId: scope.data.marketplace,
          actor: "tancommerce-stripe-movement",
          action: "marketplace.transfer.claimed",
          outcome: "success",
          targetType: "transfer",
          targetId: movement,
          sellerId: sellerId.data,
          at: now,
        },
        `stripe-transfer-claim:${movement}`,
      );
      return { status: "claimed" as const, movementId: movement, token };
    });
  } catch {
    return { status: "ineligible" };
  }
}

/** Internal authorized worker only. An interrupted dispatch must be reconciled, never replayed. */
export async function dispatchClaimedStripeSellerMovement(value: {
  movementId: string;
  token: string;
  secretKey: string;
  resolveSellerSubject: (input: {
    transaction: StorageOps;
    marketplaceId: string;
    sellerId: string;
  }) => Promise<string | null>;
}): Promise<
  | { status: "ineligible" | "needs_reconciliation" | "not_started" | "unknown" }
  | { status: "submitted"; transferId: string }
> {
  value = { ...value };
  if (
    !/^movement-[a-f0-9]{64}$/.test(value.movementId) ||
    !/^[a-f0-9]{64}$/.test(value.token) ||
    typeof value.resolveSellerSubject !== "function"
  ) {
    return { status: "ineligible" };
  }
  const storage = await getCheckoutStorage();
  const initialRow = await storage.getDocument(
    marketplaceSellerMovementCollection.name,
    value.movementId,
  );
  const parsed = movementSchema.safeParse(initialRow?.doc.movement);
  if (
    !initialRow ||
    initialRow.deletedAt ||
    !parsed.success ||
    parsed.data.movementId !== value.movementId ||
    parsed.data.tokenHash !== hash(value.token)
  ) {
    return { status: "ineligible" };
  }
  const initial = parsed.data;
  if (initial.state !== "claimed") {
    return { status: "needs_reconciliation" };
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(value.secretKey)?.[1];
  if (mode !== initial.scope.environment) {
    return { status: "not_started" };
  }
  let sourceChargeId: string;
  try {
    const stripe = new Stripe(value.secretKey, {
      httpClient: Stripe.createFetchHttpClient(),
      maxNetworkRetries: 0,
      timeout: 10_000,
    });
    const account = await stripe.accounts.retrieveCurrent();
    const intent = await stripe.paymentIntents.retrieve(initial.paymentIntentId);
    if (
      account.object !== "account" ||
      account.id !== initial.scope.account ||
      intent.object !== "payment_intent" ||
      intent.id !== initial.paymentIntentId ||
      intent.livemode !== (initial.scope.environment === "live") ||
      intent.status !== "succeeded" ||
      intent.amount_received !== initial.paymentAmount ||
      intent.currency !== initial.currency.toLowerCase() ||
      intent.transfer_group !== initial.transferGroup ||
      typeof intent.latest_charge !== "string" ||
      !/^ch_[a-zA-Z0-9]+$/.test(intent.latest_charge)
    ) {
      return { status: "not_started" };
    }
    sourceChargeId = intent.latest_charge;
  } catch {
    return { status: "not_started" };
  }
  try {
    const begun = await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, initial.checkoutId);
      const order = await tx.getDocument(orderCollection.name, initial.orderId);
      const row = await tx.getDocument(marketplaceSellerMovementCollection.name, value.movementId);
      const current = movementSchema.safeParse(row?.doc.movement);
      if (
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        !row ||
        row.deletedAt ||
        !current.success ||
        JSON.stringify(current.data) !== JSON.stringify(initial) ||
        initial.movementId !== movementId(initial.orderId, initial.sellerId) ||
        order.doc.checkoutAttemptId !== initial.checkoutId ||
        attempt.doc.paymentStatus !== "paid" ||
        !canFulfillPaidOrder(order.doc.paymentStatus) ||
        order.doc.stripePaymentIntentId !== initial.paymentIntentId ||
        order.doc.amount !== initial.paymentAmount ||
        order.doc.currency !== initial.currency ||
        hash(JSON.stringify(attempt.doc.marketplaceRouting)) !== initial.routingDigest
      ) {
        return false;
      }
      assertStripeIdentity(attempt.doc);
      const route = readStripeMarketplaceRouting(attempt.doc, initial.checkoutId, initial.scope);
      const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
      const seller = route.sellers.find((item) => item.sellerId === initial.sellerId);
      if (
        !seller ||
        seller.recipientId !== initial.recipientId ||
        seller.country !== initial.country ||
        seller.amount !== initial.amount ||
        seller.subjectHash !== initial.subjectHash ||
        seller.proofHash !== initial.proofHash ||
        route.currency !== initial.currency ||
        route.transferGroup !== initial.transferGroup ||
        allocation.payableAmount !== initial.paymentAmount ||
        attempt.doc.stripeAccountId !== initial.scope.account
      ) {
        return false;
      }
      const subject = await value.resolveSellerSubject({
        transaction: tx,
        marketplaceId: initial.scope.marketplace,
        sellerId: initial.sellerId,
      });
      if (
        !subject ||
        !(await checkStripeSellerAssociation(tx, {
          scope: initial.scope,
          sellerId: initial.sellerId,
          sellerSubject: subject,
          currency: initial.currency,
          recipientId: initial.recipientId,
          country: initial.country,
          subjectHash: initial.subjectHash,
          proofHash: initial.proofHash,
        }))
      ) {
        return false;
      }
      const refundRow = await tx.getDocument(
        marketplaceRefundLedgerCollection.name,
        `refund-ledger-${hash(initial.orderId)}`,
      );
      if (refundRow) {
        const ledger = marketplaceRefundLedgerSchema.safeParse(refundRow.doc.ledger);
        if (
          refundRow.deletedAt ||
          refundRow.doc.orderId !== initial.orderId ||
          !ledger.success ||
          ledger.data.orderId !== initial.orderId ||
          ledger.data.entries.some(
            (entry) =>
              entry.allocation.units.some((unit) => unit.sellerId === initial.sellerId) ||
              entry.allocation.sellers.some((item) => item.sellerId === initial.sellerId),
          )
        ) {
          return false;
        }
      }
      if (
        allocation.routing === "fulfillment" &&
        (
          await claimMarketplaceDispatchInTransaction(tx, {
            orderId: initial.orderId,
            sellerId: initial.sellerId,
          })
        ).status !== "already_claimed"
      ) {
        return false;
      }
      await putTransactionalDocument({
        tx,
        collection: marketplaceSellerMovementCollection.name,
        id: initial.movementId,
        title: initial.movementId,
        existing: row,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        document: {
          movement: { ...initial, state: "dispatching", sourceChargeId, updatedAt: Date.now() },
          published: false,
        },
      });
      return true;
    });
    if (!begun) {
      return { status: "needs_reconciliation" };
    }
  } catch {
    return { status: "needs_reconciliation" };
  }
  const result = await submitStripeTransferOnce({
    ...initial,
    secretKey: value.secretKey,
    sourceChargeId,
  });
  try {
    await storage.transaction(async (tx) => {
      const row = await tx.getDocument(
        marketplaceSellerMovementCollection.name,
        initial.movementId,
      );
      const current = movementSchema.safeParse(row?.doc.movement);
      if (
        !row ||
        row.deletedAt ||
        !current.success ||
        current.data.state !== "dispatching" ||
        current.data.tokenHash !== initial.tokenHash ||
        current.data.sourceChargeId !== sourceChargeId
      ) {
        throw new Error("Movement requires reconciliation");
      }
      const state = result.status === "created" ? "submitted" : result.status;
      const updated: z.infer<typeof movementSchema> = {
        ...current.data,
        state,
        updatedAt: Date.now(),
      };
      if (result.status === "created") {
        updated.providerTransferId = result.transferId;
      }
      await putTransactionalDocument({
        tx,
        collection: marketplaceSellerMovementCollection.name,
        id: initial.movementId,
        title: initial.movementId,
        existing: row,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        document: {
          movement: updated,
          published: false,
        },
      });
      await appendMarketplaceAudit(
        tx,
        {
          marketplaceId: current.data.scope.marketplace,
          actor: "tancommerce-stripe-movement",
          action: "marketplace.transfer.dispatched",
          outcome:
            result.status === "created"
              ? "success"
              : result.status === "unknown"
                ? "unknown"
                : "failed",
          targetType: "transfer",
          targetId: initial.movementId,
          sellerId: initial.sellerId,
          at: updated.updatedAt,
        },
        `stripe-transfer-dispatch:${initial.movementId}:${state}`,
      );
    });
  } catch {
    return { status: "unknown" };
  }
  return result.status === "created"
    ? { status: "submitted", transferId: result.transferId }
    : result;
}

/** Recover an undispatched claim or a provider preflight that definitively sent nothing. */
export async function recoverStripeSellerMovementClaim(value: {
  movementId: string;
  scope: PaymentProviderScope;
}): Promise<{ status: "unavailable" } | { status: "recovered"; token: string }> {
  const scope = scopeSchema.safeParse(value.scope);
  const requestedId = value.movementId;
  if (!scope.success || !/^movement-[a-f0-9]{64}$/.test(requestedId)) {
    return { status: "unavailable" };
  }
  const storage = await getCheckoutStorage();
  const initialRow = await storage.getDocument(
    marketplaceSellerMovementCollection.name,
    requestedId,
  );
  const initial = movementSchema.safeParse(initialRow?.doc.movement);
  if (
    !initialRow ||
    initialRow.deletedAt ||
    !initial.success ||
    !["claimed", "not_started"].includes(initial.data.state) ||
    Boolean(initial.data.providerTransferId) ||
    (initial.data.state === "claimed" && Boolean(initial.data.sourceChargeId)) ||
    (initial.data.state === "not_started" && !initial.data.sourceChargeId) ||
    initial.data.movementId !== requestedId ||
    initial.data.movementId !== movementId(initial.data.orderId, initial.data.sellerId) ||
    JSON.stringify(initial.data.scope) !== JSON.stringify(scope.data)
  ) {
    return { status: "unavailable" };
  }
  const movement = initial.data;
  try {
    return await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, movement.checkoutId);
      const order = await tx.getDocument(orderCollection.name, movement.orderId);
      const row = await tx.getDocument(marketplaceSellerMovementCollection.name, requestedId);
      const current = movementSchema.safeParse(row?.doc.movement);
      if (
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        !row ||
        row.deletedAt ||
        !current.success ||
        JSON.stringify(current.data) !== JSON.stringify(movement) ||
        attempt.doc.paymentStatus !== "paid" ||
        !canFulfillPaidOrder(order.doc.paymentStatus) ||
        order.doc.checkoutAttemptId !== movement.checkoutId ||
        order.doc.stripePaymentIntentId !== movement.paymentIntentId ||
        hash(JSON.stringify(attempt.doc.marketplaceRouting)) !== movement.routingDigest
      ) {
        return { status: "unavailable" as const };
      }
      assertStripeIdentity(attempt.doc);
      readStripeMarketplaceRouting(attempt.doc, movement.checkoutId, movement.scope);
      const token = randomBytes(32).toString("hex");
      const updated: z.infer<typeof movementSchema> = {
        ...movement,
        state: "claimed",
        tokenHash: hash(token),
        updatedAt: Date.now(),
      };
      delete updated.sourceChargeId;
      await putTransactionalDocument({
        tx,
        collection: marketplaceSellerMovementCollection.name,
        id: requestedId,
        title: requestedId,
        existing: row,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        document: {
          movement: updated,
          published: false,
        },
      });
      return { status: "recovered" as const, token };
    });
  } catch {
    return { status: "unavailable" };
  }
}

/** Authorized internal reconciliation; absence from Stripe never authorizes another submission. */
export async function reconcileStripeSellerMovement(value: {
  movementId: string;
  scope: PaymentProviderScope;
  secretKey: string;
}): Promise<
  { status: "unavailable" } | { status: "observed"; transferId: string; amountReversed: number }
> {
  value = { ...value, scope: { ...value.scope } };
  const scope = scopeSchema.safeParse(value.scope);
  if (!scope.success || !/^movement-[a-f0-9]{64}$/.test(value.movementId)) {
    return { status: "unavailable" };
  }
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(marketplaceSellerMovementCollection.name, value.movementId);
  const parsed = movementSchema.safeParse(row?.doc.movement);
  if (!row || row.deletedAt || !parsed.success) {
    return { status: "unavailable" };
  }
  const movement = parsed.data;
  if (
    movement.movementId !== value.movementId ||
    movement.movementId !== movementId(movement.orderId, movement.sellerId) ||
    JSON.stringify(movement.scope) !== JSON.stringify(scope.data) ||
    !movement.sourceChargeId ||
    !["dispatching", "unknown", "submitted"].includes(movement.state)
  ) {
    return { status: "unavailable" };
  }
  const observed = await findStripeTransfer({
    ...movement,
    sourceChargeId: movement.sourceChargeId,
    secretKey: value.secretKey,
  });
  if (
    observed.status !== "observed" ||
    (movement.providerTransferId && movement.providerTransferId !== observed.transferId) ||
    (movement.observedReversedAmount !== undefined &&
      observed.amountReversed < movement.observedReversedAmount)
  ) {
    return { status: "unavailable" };
  }
  try {
    const saved = await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, movement.checkoutId);
      const order = await tx.getDocument(orderCollection.name, movement.orderId);
      const currentRow = await tx.getDocument(
        marketplaceSellerMovementCollection.name,
        value.movementId,
      );
      const current = movementSchema.safeParse(currentRow?.doc.movement);
      if (
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        !currentRow ||
        currentRow.deletedAt ||
        !current.success ||
        JSON.stringify(current.data) !== JSON.stringify(movement) ||
        order.doc.checkoutAttemptId !== movement.checkoutId ||
        order.doc.stripePaymentIntentId !== movement.paymentIntentId ||
        hash(JSON.stringify(attempt.doc.marketplaceRouting)) !== movement.routingDigest
      ) {
        return false;
      }
      assertStripeIdentity(attempt.doc);
      const route = readStripeMarketplaceRouting(attempt.doc, movement.checkoutId, movement.scope);
      const seller = route.sellers.find((item) => item.sellerId === movement.sellerId);
      if (
        !seller ||
        seller.recipientId !== movement.recipientId ||
        seller.amount !== movement.amount ||
        route.currency !== movement.currency ||
        route.transferGroup !== movement.transferGroup
      ) {
        return false;
      }
      if (
        movement.state !== "submitted" ||
        movement.observedReversedAmount !== observed.amountReversed
      ) {
        const now = Date.now();
        await putTransactionalDocument({
          tx,
          collection: marketplaceSellerMovementCollection.name,
          id: movement.movementId,
          title: movement.movementId,
          existing: currentRow,
          expectedRevision: z.int().positive().parse(currentRow.doc._revision),
          document: {
            movement: {
              ...movement,
              state: "submitted",
              providerTransferId: observed.transferId,
              observedReversedAmount: observed.amountReversed,
              reversalObservedAt: now,
              updatedAt: now,
            },
            published: false,
          },
        });
      }
      return true;
    });
    return saved
      ? {
          status: "observed",
          transferId: observed.transferId,
          amountReversed: observed.amountReversed,
        }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

/** Host-authorized server scheduler entry point; never expose this function directly to clients. */
export async function processStripeMarketplaceSellerMovement(
  value: Parameters<typeof claimStripeSellerMovement>[0],
) {
  const input = { ...value, scope: { ...value.scope } };
  const scope = scopeSchema.safeParse(input.scope);
  const order = id.safeParse(input.orderId);
  const seller = id.safeParse(input.sellerId);
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (
    !scope.success ||
    !order.success ||
    !seller.success ||
    !secretKey ||
    typeof input.resolveSellerSubject !== "function"
  ) {
    return { status: "ineligible" as const };
  }
  const movement = movementId(order.data, seller.data);
  const storage = await getCheckoutStorage();
  const existing = await storage.getDocument(marketplaceSellerMovementCollection.name, movement);
  let token: string;
  if (existing) {
    const recovered = await recoverStripeSellerMovementClaim({
      movementId: movement,
      scope: scope.data,
    });
    if (recovered.status === "recovered") {
      token = recovered.token;
    } else {
      const observed = await reconcileStripeSellerMovement({
        movementId: movement,
        scope: scope.data,
        secretKey,
      });
      return observed.status === "observed"
        ? observed
        : { status: "needs_reconciliation" as const };
    }
  } else {
    const claim = await claimStripeSellerMovement({ ...input, scope: scope.data });
    if (claim.status !== "claimed") {
      return claim;
    }
    token = claim.token;
  }
  return dispatchClaimedStripeSellerMovement({
    movementId: movement,
    token,
    secretKey,
    resolveSellerSubject: input.resolveSellerSubject,
  });
}

/** Process the frozen seller set of a paid order from a trusted host scheduler. */
export async function processStripeMarketplaceOrder(
  value: Omit<Parameters<typeof claimStripeSellerMovement>[0], "sellerId">,
) {
  const input = { ...value, scope: { ...value.scope } };
  const scope = scopeSchema.safeParse(input.scope);
  const orderId = id.safeParse(input.orderId);
  if (!scope.success || !orderId.success || typeof input.resolveSellerSubject !== "function") {
    return { status: "ineligible" as const };
  }
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, orderId.data);
  const checkoutId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !checkoutId.success) {
    return { status: "ineligible" as const };
  }
  let sellers: Array<string>;
  try {
    sellers = await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, checkoutId.data);
      const order = await tx.getDocument(orderCollection.name, orderId.data);
      if (
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        order.doc.checkoutAttemptId !== checkoutId.data ||
        attempt.doc.paymentStatus !== "paid" ||
        !hasCapturedOrderPayment(order.doc.paymentStatus)
      ) {
        throw new Error("Order is not paid");
      }
      assertStripeIdentity(attempt.doc);
      const route = readStripeMarketplaceRouting(attempt.doc, checkoutId.data, scope.data);
      const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
      if (
        order.doc.amount !== allocation.payableAmount ||
        order.doc.currency !== allocation.currency ||
        attempt.doc.stripeAccountId !== scope.data.account ||
        !/^pi_[a-zA-Z0-9_]+$/.test(String(order.doc.stripePaymentIntentId))
      ) {
        throw new Error("Order is inconsistent");
      }
      return route.sellers.map((seller) => seller.sellerId);
    });
  } catch {
    return { status: "ineligible" as const };
  }
  const results = [];
  for (const sellerId of sellers) {
    const result = await processStripeMarketplaceSellerMovement({
      ...input,
      scope: scope.data,
      sellerId,
    });
    results.push({ sellerId, ...result });
  }
  return { status: "processed" as const, sellers: results };
}

/** Page paid orders for a host scheduler; repeat from the beginning after reaching the end. */
export async function recoverStripeMarketplaceOrders(
  value: Omit<Parameters<typeof claimStripeSellerMovement>[0], "orderId" | "sellerId"> & {
    cursor?: string;
    limit?: number;
  },
) {
  const input = { ...value, scope: { ...value.scope } };
  const scope = scopeSchema.parse(input.scope);
  const cursor = input.cursor === undefined ? undefined : id.parse(input.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(input.limit ?? 25);
  if (typeof input.resolveSellerSubject !== "function") {
    throw new Error("Seller identity resolver is required");
  }
  const storage = await getCheckoutStorage();
  const where: Array<NonNullable<Parameters<StorageOps["queryDocuments"]>[0]["where"]>[number]> = [
    {
      or: [
        { field: "paymentStatus", value: "paid", scalar: true },
        { field: "paymentStatus", value: "partially_refunded", scalar: true },
        { field: "paymentStatus", value: "refunded", scalar: true },
      ],
    },
  ];
  if (cursor) {
    where.push({ field: "id", op: "gt" as const, value: cursor });
  }
  const page = await storage.queryDocuments({
    collections: [orderCollection.name],
    where,
    sort: { field: "id", dir: "asc" },
    limit: limit + 1,
  });
  const rows = page.items.slice(0, limit);
  const items = [];
  for (const row of rows) {
    const checkoutId = id.safeParse(row.doc.checkoutAttemptId);
    if (!checkoutId.success) {
      throw new Error("Paid order recovery identity is unavailable.");
    }
    const attempt = await storage.getDocument(checkoutAttemptCollection.name, checkoutId.data);
    if (!attempt || attempt.deletedAt) {
      throw new Error("Paid order recovery attempt is unavailable.");
    }
    if (attempt.doc.marketplaceEnabled !== true) {
      continue;
    }
    const provider = z.object({ provider: z.string() }).safeParse(attempt.doc.providerIdentity);
    if (provider.success && provider.data.provider !== "stripe") {
      continue;
    }
    const routing = z.object({ scope: scopeSchema }).safeParse(attempt.doc.marketplaceRouting);
    if (!routing.success) {
      throw new Error("Marketplace recovery scope is unavailable.");
    }
    if (JSON.stringify(routing.data.scope) !== JSON.stringify(scope)) {
      continue;
    }
    const result = await processStripeMarketplaceOrder({
      orderId: row.id,
      scope,
      resolveSellerSubject: input.resolveSellerSubject,
    });
    items.push({ orderId: row.id, ...result });
  }
  return { items, nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null };
}

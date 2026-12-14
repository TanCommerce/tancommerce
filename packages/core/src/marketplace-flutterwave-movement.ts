import { createHash, randomBytes } from "node:crypto";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  marketplaceFlutterwaveMovementCollection,
  marketplaceRefundLedgerCollection,
  orderCollection,
} from "./collections/index.ts";
import { marketplaceRefundLedgerSchema } from "./marketplace-refund-reservation.ts";
import { claimMarketplaceDispatchInTransaction } from "./marketplace-fulfillment.ts";
import {
  checkFlutterwaveSellerAssociation,
  readFlutterwaveMarketplaceRouting,
} from "./marketplace-onboarding.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { canFulfillPaidOrder, hasCapturedOrderPayment } from "./order-payment-state.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { assertProviderAttemptIdentity, providerAttemptSchema } from "./provider-checkout-start.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";

const context = systemContext("dispatch a verified Flutterwave seller payout");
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
const movementIdSchema = z.string().regex(/^movement-[a-f0-9]{64}$/);
const movementSchema = z
  .strictObject({
    movementId: movementIdSchema,
    orderId: id,
    checkoutId: id,
    sellerId: id,
    scope: scopeSchema,
    recipientId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    country: z.string().regex(/^[A-Z]{2}$/),
    senderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    reference: z.string().regex(/^[a-zA-Z0-9-]{6,42}$/),
    idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{12,255}$/),
    narration: z.string().min(1).max(180),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amount: z.int().positive(),
    paymentId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
    paymentAmount: z.int().positive(),
    subjectHash: z.hash("sha256"),
    proofHash: z.hash("sha256"),
    routingDigest: z.hash("sha256"),
    tokenHash: z.hash("sha256"),
    state: z.enum(["claimed", "dispatching", "unknown", "not_started", "observed"]),
    submittedAt: z.int().positive().optional(),
    providerTransferId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,128}$/)
      .optional(),
    providerStatus: z
      .enum(["NEW", "PENDING", "FAILED", "SUCCESSFUL", "CANCELLED", "INITIATED"])
      .optional(),
    createdAt: z.int().positive(),
    updatedAt: z.int().positive(),
  })
  .superRefine((movement, ctx) => {
    const hasProviderObservation =
      movement.providerTransferId !== undefined || movement.providerStatus !== undefined;
    if (
      (["claimed", "not_started"].includes(movement.state) && movement.submittedAt !== undefined) ||
      (["dispatching", "unknown", "observed"].includes(movement.state) &&
        movement.submittedAt === undefined) ||
      (movement.providerTransferId === undefined) !== (movement.providerStatus === undefined) ||
      (movement.state === "observed") !== hasProviderObservation ||
      movement.amount > movement.paymentAmount
    ) {
      ctx.addIssue({ code: "custom", message: "Invalid Flutterwave movement observation" });
    }
  });

type Movement = z.infer<typeof movementSchema>;
type TransferInput = {
  sellerId: string;
  recipientId: string;
  senderId: string;
  reference: string;
  idempotencyKey: string;
  narration: string;
  amount: { amount: number; currency: string };
};
type TransferStatus = "NEW" | "PENDING" | "FAILED" | "SUCCESSFUL" | "CANCELLED" | "INITIATED";
type TransferObservation = {
  status: "observed";
  transferId: string;
  reference: string;
  providerStatus: TransferStatus;
  amount: { amount: number; currency: string };
};
export type FlutterwaveMarketplaceTransferAdapter = {
  scope: PaymentProviderScope;
  senderId: string;
  verifyPayment: (input: {
    reference: string;
    amount: { amount: number; currency: string };
  }) => Promise<
    | { status: "unresolved" }
    | {
        status: "verified_paid";
        reference: string;
        paymentId: string;
        amount: { amount: number; currency: string };
      }
  >;
  /** `not_started` must guarantee that no transfer HTTP request was sent; otherwise return `unknown`. */
  submitOnce: (
    input: TransferInput,
  ) => Promise<TransferObservation | { status: "not_started" | "unknown" }>;
  inspectByReference: (
    input: TransferInput,
    window: { from: string; to: string },
  ) => Promise<TransferObservation | { status: "unresolved" }>;
};
/** Resolve and lock the host-side seller subject in the supplied transaction. */
export type FlutterwaveSellerSubjectResolver = (input: {
  transaction: StorageOps;
  marketplaceId: string;
  sellerId: string;
}) => Promise<string | null>;

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function movementId(orderId: string, sellerId: string) {
  return `movement-${hash(JSON.stringify([orderId, sellerId]))}`;
}
function movementReference(orderId: string, sellerId: string) {
  return `tcflw-${hash(JSON.stringify(["payout-reference", orderId, sellerId])).slice(0, 36)}`;
}
function movementKey(orderId: string, sellerId: string) {
  return `tcflw-idem-${hash(JSON.stringify(["payout-key", orderId, sellerId]))}`;
}
function paymentEvidence(
  attempt: NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>,
  order: NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>,
  scope: PaymentProviderScope,
) {
  const attemptState = providerAttemptSchema.parse(attempt.doc.providerAttempt);
  assertProviderAttemptIdentity(attempt.doc, attemptState);
  const identity = z
    .strictObject({
      provider: z.literal("flutterwave"),
      account: id,
      environment: z.enum(["test", "live"]),
      paymentId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
    })
    .parse(order.doc.providerPaymentIdentity);
  const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
  const amount = z.int().positive().parse(order.doc.amount);
  if (
    attemptState.provider !== "flutterwave" ||
    JSON.stringify(attemptState.scope) !== JSON.stringify(scope) ||
    identity.account !== scope.account ||
    identity.environment !== scope.environment ||
    order.doc.providerPaymentKey !==
      hash(JSON.stringify(["flutterwave", scope.account, scope.environment, identity.paymentId])) ||
    !/^provider-event-[a-f0-9]{64}$/.test(String(order.doc.marketplaceSettlementEventId)) ||
    amount !== allocation.payableAmount ||
    order.doc.currency !== allocation.currency ||
    allocation.routing !== "fulfillment" ||
    allocation.feeBearer !== "platform"
  ) {
    throw new Error("Flutterwave paid order identity is inconsistent");
  }
  const route = readFlutterwaveMarketplaceRouting(attempt.doc, attempt.id, scope);
  return { identity, allocation, route, amount, attemptState };
}

async function sellerRefundExists(tx: StorageOps, orderId: string, sellerId: string) {
  const row = await tx.getDocument(
    marketplaceRefundLedgerCollection.name,
    `refund-ledger-${hash(orderId)}`,
  );
  if (!row) {
    return false;
  }
  const ledger = marketplaceRefundLedgerSchema.safeParse(row.doc.ledger);
  if (
    row.deletedAt ||
    !ledger.success ||
    row.doc.orderId !== orderId ||
    ledger.data.orderId !== orderId
  ) {
    return true;
  }
  return ledger.data.entries.some(
    (entry) =>
      entry.allocation.units.some((unit) => unit.sellerId === sellerId) ||
      entry.allocation.sellers.some((seller) => seller.sellerId === sellerId),
  );
}

async function recheckSeller(
  tx: StorageOps,
  movement: Movement,
  resolveSellerSubject: FlutterwaveSellerSubjectResolver,
) {
  let sellerSubject: string | null;
  try {
    sellerSubject = await resolveSellerSubject({
      transaction: tx,
      marketplaceId: movement.scope.marketplace,
      sellerId: movement.sellerId,
    });
  } catch {
    return false;
  }
  return Boolean(
    sellerSubject &&
    (await checkFlutterwaveSellerAssociation(tx, {
      scope: movement.scope,
      sellerId: movement.sellerId,
      sellerSubject,
      currency: movement.currency,
      recipientId: movement.recipientId,
      country: movement.country,
      subjectHash: movement.subjectHash,
      proofHash: movement.proofHash,
    })),
  );
}

function transferInput(movement: Movement): TransferInput {
  return {
    sellerId: movement.sellerId,
    recipientId: movement.recipientId,
    senderId: movement.senderId,
    reference: movement.reference,
    idempotencyKey: movement.idempotencyKey,
    narration: movement.narration,
    amount: { amount: movement.amount, currency: movement.currency },
  };
}

function validObservation(value: unknown, movement: Movement): TransferObservation | null {
  const observation = z
    .strictObject({
      status: z.literal("observed"),
      transferId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
      reference: z.string().regex(/^[a-zA-Z0-9-]{6,42}$/),
      providerStatus: z.enum(["NEW", "PENDING", "FAILED", "SUCCESSFUL", "CANCELLED", "INITIATED"]),
      amount: z.strictObject({
        amount: z.int().positive(),
        currency: z.string().regex(/^[A-Z]{3}$/),
      }),
    })
    .safeParse(value);
  if (
    !observation.success ||
    observation.data.reference !== movement.reference ||
    observation.data.amount.amount !== movement.amount ||
    observation.data.amount.currency !== movement.currency
  ) {
    return null;
  }
  return observation.data;
}

/** Private, seller-scoped payout projection; never returns provider recipient or account IDs. */
export async function readFlutterwaveSellerTransferObservation(value: {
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
  const attemptState = providerAttemptSchema.safeParse(value.attempt.providerAttempt);
  if (!attemptState.success || attemptState.data.provider !== "flutterwave") {
    return null;
  }
  assertProviderAttemptIdentity(value.attempt, attemptState.data);
  const identity = z
    .strictObject({
      provider: z.literal("flutterwave"),
      account: id,
      environment: z.enum(["test", "live"]),
      paymentId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
    })
    .safeParse(value.order.providerPaymentIdentity);
  const scope = attemptState.data.scope;
  if (
    !identity.success ||
    identity.data.account !== scope.account ||
    identity.data.environment !== scope.environment ||
    value.order.providerPaymentKey !==
      hash(
        JSON.stringify(["flutterwave", scope.account, scope.environment, identity.data.paymentId]),
      )
  ) {
    throw new Error("Flutterwave seller transfer identity is unavailable");
  }
  const route = readFlutterwaveMarketplaceRouting(value.attempt, value.checkoutId, scope);
  if (
    route.marketplaceId !== value.marketplaceId ||
    route.currency !== value.currency ||
    value.order.amount !== route.payableAmount ||
    value.order.currency !== route.currency
  ) {
    throw new Error("Flutterwave seller transfer route is unavailable");
  }
  const seller = route.sellers.find((item) => item.sellerId === value.sellerId);
  if (!seller || seller.amount !== value.amount) {
    throw new Error("Flutterwave seller transfer allocation is unavailable");
  }
  const key = movementId(value.orderId, value.sellerId);
  const row = await value.transaction.getDocument(
    marketplaceFlutterwaveMovementCollection.name,
    key,
  );
  if (!row) {
    return { status: "no_recorded_transfer" as const };
  }
  const parsed = movementSchema.safeParse(row.doc.movement);
  if (
    row.deletedAt ||
    !parsed.success ||
    parsed.data.movementId !== key ||
    parsed.data.orderId !== value.orderId ||
    parsed.data.checkoutId !== value.checkoutId ||
    parsed.data.sellerId !== value.sellerId ||
    JSON.stringify(parsed.data.scope) !== JSON.stringify(scope) ||
    parsed.data.recipientId !== seller.recipientId ||
    parsed.data.country !== seller.country ||
    parsed.data.currency !== value.currency ||
    parsed.data.amount !== seller.amount ||
    parsed.data.paymentId !== identity.data.paymentId ||
    parsed.data.paymentAmount !== route.payableAmount ||
    parsed.data.subjectHash !== seller.subjectHash ||
    parsed.data.proofHash !== seller.proofHash ||
    parsed.data.routingDigest !== hash(JSON.stringify(value.attempt.marketplaceRouting))
  ) {
    throw new Error("Flutterwave seller transfer observation is inconsistent");
  }
  if (parsed.data.state === "claimed" || parsed.data.state === "not_started") {
    return { status: "not_submitted" as const };
  }
  if (parsed.data.state === "dispatching" || parsed.data.state === "unknown") {
    return { status: "unconfirmed" as const };
  }
  if (!parsed.data.providerTransferId || !parsed.data.providerStatus) {
    throw new Error("Flutterwave seller transfer observation is unavailable");
  }
  return {
    status: "transfer_observed" as const,
    providerStatus: parsed.data.providerStatus,
    reconciliationRequired: ["FAILED", "CANCELLED"].includes(parsed.data.providerStatus),
  };
}

/** Persist a seller payout intent and claim fulfillment in one storage transaction. */
export async function claimFlutterwaveSellerMovement(value: {
  orderId: string;
  sellerId: string;
  scope: PaymentProviderScope;
  senderId: string;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const orderId = id.safeParse(value.orderId);
  const sellerId = id.safeParse(value.sellerId);
  const scope = scopeSchema.safeParse(value.scope);
  if (
    !orderId.success ||
    !sellerId.success ||
    !scope.success ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(value.senderId) ||
    typeof value.resolveSellerSubject !== "function"
  ) {
    return { status: "ineligible" as const };
  }
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, orderId.data);
  const checkoutId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !checkoutId.success) {
    return { status: "ineligible" as const };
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
        !hasCapturedOrderPayment(order.doc.paymentStatus) ||
        !canFulfillPaidOrder(order.doc.paymentStatus)
      ) {
        return { status: "ineligible" as const };
      }
      const evidence = paymentEvidence(attempt, order, scope.data);
      const seller = evidence.route.sellers.find((item) => item.sellerId === sellerId.data);
      if (!seller || evidence.amount !== evidence.allocation.payableAmount) {
        return { status: "ineligible" as const };
      }
      if (await sellerRefundExists(tx, orderId.data, sellerId.data)) {
        return { status: "ineligible" as const };
      }
      const movementIdValue = movementId(orderId.data, sellerId.data);
      const previous = await tx.getDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movementIdValue,
      );
      if (previous) {
        const parsedPrevious = movementSchema.safeParse(previous.doc.movement);
        if (
          previous.deletedAt ||
          !parsedPrevious.success ||
          parsedPrevious.data.orderId !== orderId.data ||
          parsedPrevious.data.checkoutId !== checkoutId.data ||
          parsedPrevious.data.sellerId !== sellerId.data ||
          JSON.stringify(parsedPrevious.data.scope) !== JSON.stringify(scope.data) ||
          parsedPrevious.data.recipientId !== seller.recipientId ||
          parsedPrevious.data.country !== seller.country ||
          parsedPrevious.data.senderId !== value.senderId ||
          parsedPrevious.data.reference !== movementReference(orderId.data, sellerId.data) ||
          parsedPrevious.data.idempotencyKey !== movementKey(orderId.data, sellerId.data) ||
          parsedPrevious.data.currency !== evidence.allocation.currency ||
          parsedPrevious.data.amount !== seller.amount ||
          parsedPrevious.data.paymentId !== evidence.identity.paymentId ||
          parsedPrevious.data.paymentAmount !== evidence.amount ||
          parsedPrevious.data.subjectHash !== seller.subjectHash ||
          parsedPrevious.data.proofHash !== seller.proofHash ||
          parsedPrevious.data.routingDigest !== hash(JSON.stringify(attempt.doc.marketplaceRouting))
        ) {
          return { status: "needs_reconciliation" as const };
        }
        if (!["claimed", "not_started"].includes(parsedPrevious.data.state)) {
          return { status: "needs_reconciliation" as const };
        }
        if (!(await recheckSeller(tx, parsedPrevious.data, value.resolveSellerSubject))) {
          return { status: "ineligible" as const };
        }
        const token = randomBytes(32).toString("hex");
        const reclaimed: Movement = {
          ...parsedPrevious.data,
          state: "claimed",
          tokenHash: hash(token),
          updatedAt: Date.now(),
        };
        delete reclaimed.submittedAt;
        delete reclaimed.providerTransferId;
        delete reclaimed.providerStatus;
        await commitDocument(
          marketplaceFlutterwaveMovementCollection.name,
          movementIdValue,
          { movement: reclaimed, published: false },
          {
            ctx: context,
            actor: "tancommerce-flutterwave-movement",
            expectedRevision: z.int().positive().parse(previous.doc._revision),
            expectedPendingVersion: 0,
          },
        );
        await appendMarketplaceAudit(
          tx,
          {
            marketplaceId: scope.data.marketplace,
            actor: "tancommerce-flutterwave-movement",
            action: "marketplace.transfer.claimed",
            outcome: "success",
            targetType: "transfer",
            targetId: movementIdValue,
            sellerId: sellerId.data,
            at: reclaimed.updatedAt,
          },
          `flutterwave-transfer-reclaim:${movementIdValue}:${reclaimed.updatedAt}`,
        );
        return { status: "claimed" as const, movementId: movementIdValue, token };
      }
      const provisional: Movement = {
        movementId: movementIdValue,
        orderId: orderId.data,
        checkoutId: checkoutId.data,
        sellerId: sellerId.data,
        scope: scope.data,
        recipientId: seller.recipientId,
        country: seller.country,
        senderId: value.senderId,
        reference: movementReference(orderId.data, sellerId.data),
        idempotencyKey: movementKey(orderId.data, sellerId.data),
        narration: `TanCommerce seller payout ${hash(orderId.data).slice(0, 16)}`,
        currency: evidence.allocation.currency,
        amount: seller.amount,
        paymentId: evidence.identity.paymentId,
        paymentAmount: evidence.amount,
        subjectHash: seller.subjectHash,
        proofHash: seller.proofHash,
        routingDigest: hash(JSON.stringify(attempt.doc.marketplaceRouting)),
        tokenHash: hash(randomBytes(32).toString("hex")),
        state: "claimed",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (!(await recheckSeller(tx, provisional, value.resolveSellerSubject))) {
        return { status: "ineligible" as const };
      }
      const fulfillment = await claimMarketplaceDispatchInTransaction(tx, {
        orderId: orderId.data,
        sellerId: sellerId.data,
      });
      if (fulfillment.status !== "claimed" || fulfillment.movementId !== movementIdValue) {
        return { status: "ineligible" as const };
      }
      const token = randomBytes(32).toString("hex");
      const next = { ...provisional, tokenHash: hash(token) };
      await commitDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movementIdValue,
        { movement: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-flutterwave-movement",
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
      await appendMarketplaceAudit(
        tx,
        {
          marketplaceId: scope.data.marketplace,
          actor: "tancommerce-flutterwave-movement",
          action: "marketplace.transfer.claimed",
          outcome: "success",
          targetType: "transfer",
          targetId: movementIdValue,
          sellerId: sellerId.data,
          at: Date.now(),
        },
        `flutterwave-transfer-claim:${movementIdValue}`,
      );
      return { status: "claimed" as const, movementId: movementIdValue, token };
    });
  } catch {
    return { status: "ineligible" as const };
  }
}

/** Reconcile only by the persisted transfer reference and bounded time window. */
export async function reconcileFlutterwaveSellerMovement(value: {
  movementId: string;
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(
    marketplaceFlutterwaveMovementCollection.name,
    value.movementId,
  );
  const parsed = movementSchema.safeParse(row?.doc.movement);
  const submittedAt = parsed.success ? parsed.data.submittedAt : undefined;
  if (
    !row ||
    row.deletedAt ||
    !parsed.success ||
    JSON.stringify(parsed.data.scope) !== JSON.stringify(value.adapter.scope) ||
    submittedAt === undefined ||
    !["dispatching", "unknown", "observed"].includes(parsed.data.state)
  ) {
    return { status: "unresolved" as const };
  }
  const movement = parsed.data;
  const fromMs = Math.max(0, submittedAt - 5 * 60_000);
  const toMs = Math.min(Date.now(), fromMs + 7 * 24 * 60 * 60_000);
  if (toMs <= fromMs) {
    return { status: "unresolved" as const };
  }
  try {
    const attemptBefore = await storage.getDocument(
      checkoutAttemptCollection.name,
      movement.checkoutId,
    );
    const checkoutAttempt = providerAttemptSchema.safeParse(attemptBefore?.doc.providerAttempt);
    if (!attemptBefore || attemptBefore.deletedAt || !checkoutAttempt.success) {
      return { status: "unresolved" as const };
    }
    const payment = await value.adapter.verifyPayment({
      reference: checkoutAttempt.data.reference,
      amount: { amount: movement.paymentAmount, currency: movement.currency },
    });
    if (
      payment.status !== "verified_paid" ||
      payment.reference !== checkoutAttempt.data.reference ||
      payment.paymentId !== movement.paymentId ||
      payment.amount.amount !== movement.paymentAmount ||
      payment.amount.currency !== movement.currency
    ) {
      return { status: "unresolved" as const };
    }
    const observed = await value.adapter.inspectByReference(transferInput(movement), {
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
    });
    const exact = validObservation(observed, movement);
    if (
      !exact ||
      (movement.providerTransferId && movement.providerTransferId !== exact.transferId) ||
      (movement.providerStatus === "SUCCESSFUL" && exact.providerStatus !== "SUCCESSFUL")
    ) {
      return { status: "unresolved" as const };
    }
    const saved = await storage.transaction(async (tx) => {
      const current = await tx.getDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movement.movementId,
      );
      const parsedCurrent = movementSchema.safeParse(current?.doc.movement);
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, movement.checkoutId);
      const order = await tx.getDocument(orderCollection.name, movement.orderId);
      if (
        !current ||
        current.deletedAt ||
        !parsedCurrent.success ||
        JSON.stringify(parsedCurrent.data) !== JSON.stringify(movement) ||
        !attempt ||
        attempt.deletedAt ||
        !order ||
        order.deletedAt ||
        order.doc.checkoutAttemptId !== movement.checkoutId ||
        attempt.doc.paymentStatus !== "paid" ||
        hash(JSON.stringify(attempt.doc.marketplaceRouting)) !== movement.routingDigest ||
        (await sellerRefundExists(tx, movement.orderId, movement.sellerId)) ||
        !(await recheckSeller(tx, movement, value.resolveSellerSubject))
      ) {
        return false;
      }
      paymentEvidence(attempt, order, movement.scope);
      const updated: Movement = {
        ...movement,
        state: "observed",
        providerTransferId: exact.transferId,
        providerStatus: exact.providerStatus,
        updatedAt: Date.now(),
      };
      await commitDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movement.movementId,
        { movement: updated, published: false },
        {
          ctx: context,
          actor: "tancommerce-flutterwave-movement",
          expectedRevision: z.int().positive().parse(current.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      await appendMarketplaceAudit(
        tx,
        {
          marketplaceId: movement.scope.marketplace,
          actor: "tancommerce-flutterwave-movement",
          action: "marketplace.transfer.reconciled",
          outcome: "success",
          targetType: "transfer",
          targetId: movement.movementId,
          sellerId: movement.sellerId,
          at: updated.updatedAt,
        },
        `flutterwave-transfer-reconcile:${movement.movementId}:${exact.transferId}:${exact.providerStatus}`,
      );
      return true;
    });
    return saved
      ? {
          status: "observed" as const,
          transferId: exact.transferId,
          providerStatus: exact.providerStatus,
        }
      : { status: "unresolved" as const };
  } catch {
    return { status: "unresolved" as const };
  }
}

/** One-shot provider submission after immutable intent persistence and independent payment readback. */
export async function dispatchClaimedFlutterwaveSellerMovement(value: {
  movementId: string;
  token: string;
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(
    marketplaceFlutterwaveMovementCollection.name,
    value.movementId,
  );
  const parsed = movementSchema.safeParse(row?.doc.movement);
  if (
    !row ||
    row.deletedAt ||
    !parsed.success ||
    parsed.data.state !== "claimed" ||
    parsed.data.tokenHash !== hash(value.token) ||
    JSON.stringify(parsed.data.scope) !== JSON.stringify(value.adapter.scope)
  ) {
    return { status: "ineligible" as const };
  }
  const movement = parsed.data;
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, movement.checkoutId);
  const attemptState = providerAttemptSchema.safeParse(attempt?.doc.providerAttempt);
  if (
    !attempt ||
    attempt.deletedAt ||
    !attemptState.success ||
    attemptState.data.provider !== "flutterwave" ||
    JSON.stringify(attemptState.data.scope) !== JSON.stringify(movement.scope)
  ) {
    return { status: "ineligible" as const };
  }
  let verified: Awaited<ReturnType<FlutterwaveMarketplaceTransferAdapter["verifyPayment"]>>;
  try {
    verified = await value.adapter.verifyPayment({
      reference: attemptState.data.reference,
      amount: { amount: movement.paymentAmount, currency: movement.currency },
    });
  } catch {
    verified = { status: "unresolved" };
  }
  if (
    verified.status !== "verified_paid" ||
    verified.reference !== attemptState.data.reference ||
    verified.paymentId !== movement.paymentId ||
    verified.amount.amount !== movement.paymentAmount ||
    verified.amount.currency !== movement.currency
  ) {
    return { status: "not_started" as const };
  }
  const begun = await storage.transaction(async (tx) => {
    const current = await tx.getDocument(
      marketplaceFlutterwaveMovementCollection.name,
      movement.movementId,
    );
    const currentMovement = movementSchema.safeParse(current?.doc.movement);
    const currentAttempt = await tx.getDocument(
      checkoutAttemptCollection.name,
      movement.checkoutId,
    );
    const order = await tx.getDocument(orderCollection.name, movement.orderId);
    if (
      !current ||
      current.deletedAt ||
      !currentMovement.success ||
      JSON.stringify(currentMovement.data) !== JSON.stringify(movement) ||
      !currentAttempt ||
      currentAttempt.deletedAt ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== movement.checkoutId ||
      currentAttempt.doc.paymentStatus !== "paid" ||
      hash(JSON.stringify(currentAttempt.doc.marketplaceRouting)) !== movement.routingDigest ||
      (await sellerRefundExists(tx, movement.orderId, movement.sellerId)) ||
      !(await recheckSeller(tx, movement, value.resolveSellerSubject))
    ) {
      return false;
    }
    const payment = paymentEvidence(currentAttempt, order, movement.scope);
    const seller = payment.route.sellers.find((item) => item.sellerId === movement.sellerId);
    if (
      !seller ||
      seller.recipientId !== movement.recipientId ||
      seller.amount !== movement.amount ||
      payment.identity.paymentId !== movement.paymentId ||
      payment.amount !== movement.paymentAmount
    ) {
      return false;
    }
    const claim = await claimMarketplaceDispatchInTransaction(tx, {
      orderId: movement.orderId,
      sellerId: movement.sellerId,
    });
    if (claim.status !== "already_claimed") {
      return false;
    }
    const updated: Movement = {
      ...movement,
      state: "dispatching",
      submittedAt: Date.now(),
      updatedAt: Date.now(),
    };
    await commitDocument(
      marketplaceFlutterwaveMovementCollection.name,
      movement.movementId,
      { movement: updated, published: false },
      {
        ctx: context,
        actor: "tancommerce-flutterwave-movement",
        expectedRevision: z.int().positive().parse(current.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return updated;
  });
  if (!begun) {
    return { status: "needs_reconciliation" as const };
  }
  let result: Awaited<ReturnType<FlutterwaveMarketplaceTransferAdapter["submitOnce"]>>;
  try {
    result = await value.adapter.submitOnce(transferInput(begun));
  } catch {
    result = { status: "unknown" };
  }
  const observation = validObservation(result, begun);
  try {
    const saved = await storage.transaction(async (tx) => {
      const current = await tx.getDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movement.movementId,
      );
      const currentMovement = movementSchema.safeParse(current?.doc.movement);
      if (
        !current ||
        current.deletedAt ||
        !currentMovement.success ||
        currentMovement.data.state !== "dispatching" ||
        currentMovement.data.tokenHash !== movement.tokenHash ||
        currentMovement.data.reference !== begun.reference
      ) {
        return false;
      }
      const updated: Movement = {
        ...currentMovement.data,
        state: observation
          ? "observed"
          : result.status === "not_started"
            ? "not_started"
            : "unknown",
        ...(observation && {
          providerTransferId: observation.transferId,
          providerStatus: observation.providerStatus,
        }),
        updatedAt: Date.now(),
      };
      if (result.status === "not_started") {
        delete updated.submittedAt;
      }
      await commitDocument(
        marketplaceFlutterwaveMovementCollection.name,
        movement.movementId,
        { movement: updated, published: false },
        {
          ctx: context,
          actor: "tancommerce-flutterwave-movement",
          expectedRevision: z.int().positive().parse(current.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      if (result.status !== "not_started") {
        await appendMarketplaceAudit(
          tx,
          {
            marketplaceId: movement.scope.marketplace,
            actor: "tancommerce-flutterwave-movement",
            action: "marketplace.transfer.dispatched",
            outcome: observation ? "success" : "unknown",
            targetType: "transfer",
            targetId: movement.movementId,
            sellerId: movement.sellerId,
            at: updated.updatedAt,
          },
          `flutterwave-transfer-dispatch:${movement.movementId}:${updated.state}`,
        );
      }
      return true;
    });
    return saved && observation
      ? {
          status: "observed" as const,
          transferId: observation.transferId,
          providerStatus: observation.providerStatus,
        }
      : saved
        ? { status: result.status }
        : { status: "unknown" as const };
  } catch {
    return { status: "unknown" as const };
  }
}

/** Process or reconcile one seller's payout. Unknown submissions are never resent. */
export async function processFlutterwaveMarketplaceSellerMovement(value: {
  orderId: string;
  sellerId: string;
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const claim = await claimFlutterwaveSellerMovement({
    orderId: value.orderId,
    sellerId: value.sellerId,
    scope: value.adapter.scope,
    senderId: value.adapter.senderId,
    resolveSellerSubject: value.resolveSellerSubject,
  });
  if (claim.status === "ineligible") {
    return claim;
  }
  if (claim.status === "claimed") {
    const result = await dispatchClaimedFlutterwaveSellerMovement({
      movementId: claim.movementId,
      token: claim.token,
      adapter: value.adapter,
      resolveSellerSubject: value.resolveSellerSubject,
    });
    return result;
  }
  const idValue = movementId(value.orderId, value.sellerId);
  return reconcileFlutterwaveSellerMovement({
    movementId: idValue,
    adapter: value.adapter,
    resolveSellerSubject: value.resolveSellerSubject,
  });
}

/** Sequentially process only the two frozen seller allocations for one fulfillment-routed order. */
export async function processFlutterwaveMarketplaceOrder(value: {
  orderId: string;
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
}) {
  const storage = await getCheckoutStorage();
  const order = await storage.getDocument(orderCollection.name, value.orderId);
  const checkoutId = id.safeParse(order?.doc.checkoutAttemptId);
  if (!order || order.deletedAt || !checkoutId.success) {
    return { status: "ineligible" as const, sellers: [] };
  }
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, checkoutId.data);
  if (!attempt || attempt.deletedAt) {
    return { status: "ineligible" as const, sellers: [] };
  }
  let route: ReturnType<typeof readFlutterwaveMarketplaceRouting>;
  try {
    route = readFlutterwaveMarketplaceRouting(attempt.doc, checkoutId.data, value.adapter.scope);
  } catch {
    return { status: "ineligible" as const, sellers: [] };
  }
  const sellers = [];
  for (const seller of route.sellers) {
    sellers.push({
      sellerId: seller.sellerId,
      ...(await processFlutterwaveMarketplaceSellerMovement({
        orderId: value.orderId,
        sellerId: seller.sellerId,
        adapter: value.adapter,
        resolveSellerSubject: value.resolveSellerSubject,
      })),
    });
  }
  return { status: "processed" as const, sellers };
}

/** Page paid Flutterwave marketplace orders for a trusted host scheduler. */
export async function recoverFlutterwaveMarketplaceOrders(value: {
  adapter: FlutterwaveMarketplaceTransferAdapter;
  resolveSellerSubject: FlutterwaveSellerSubjectResolver;
  cursor?: string;
  limit?: number;
}) {
  const adapter = value.adapter;
  const scope = scopeSchema.parse(adapter.scope);
  const cursor = value.cursor === undefined ? undefined : id.parse(value.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(value.limit ?? 25);
  if (typeof value.resolveSellerSubject !== "function") {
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
    if (provider.success && provider.data.provider !== "flutterwave") {
      continue;
    }
    const routing = z.object({ scope: scopeSchema }).safeParse(attempt.doc.marketplaceRouting);
    if (!routing.success) {
      throw new Error("Marketplace recovery scope is unavailable.");
    }
    if (JSON.stringify(routing.data.scope) !== JSON.stringify(scope)) {
      continue;
    }
    const result = await processFlutterwaveMarketplaceOrder({
      orderId: row.id,
      adapter,
      resolveSellerSubject: value.resolveSellerSubject,
    });
    items.push({ orderId: row.id, ...result });
  }
  return { items, nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null };
}

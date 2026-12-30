import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import Stripe from "stripe";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  marketplaceRefundDispatchCollection,
  marketplaceRefundLedgerCollection,
  orderCollection,
  productVariantCollection,
} from "./collections/index.ts";
import {
  marketplaceRefundLedgerSchema,
  reserveMarketplaceRefund,
} from "./marketplace-refund-reservation.ts";
import {
  readPaystackMarketplaceRouting,
  readStripeMarketplaceRouting,
} from "./marketplace-onboarding.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { readStripeSellerRecoveryTransfer } from "./marketplace-stripe-movement.ts";
import { inspectStripeTransferReversal } from "./payment-provider/stripe-transfer-reversal.ts";
import { putTransactionalDocument } from "./transactional-document.ts";
import { assertStripeIdentity } from "./payment-provider/stripe-identity.ts";
import { inspectStripeRefund, submitStripeRefundOnce } from "./payment-provider/stripe-refund.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { assertProviderAttemptIdentity, providerAttemptSchema } from "./provider-checkout-start.ts";

const context = systemContext("claim a reserved marketplace refund");
const identitySchema = z.strictObject({ orderId: z.string().min(1).max(256), requestId: z.uuid() });
const dispatchSchema = z.strictObject({
  orderId: z.string().min(1),
  requestId: z.uuid(),
  reservationDigest: z.hash("sha256"),
  actor: z.string().min(1),
  requestKey: z.string().regex(/^refund-[a-f0-9]{64}$/),
  amount: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  tokenHash: z.hash("sha256"),
  status: z.enum(["claimed", "dispatching", "unknown", "not_started", "observed"]),
  scope: z
    .strictObject({
      marketplace: z.string().min(1).max(256),
      account: z.string().min(1).max(256),
      environment: z.enum(["test", "live"]),
    })
    .optional(),
  paymentIntentId: z
    .string()
    .regex(/^pi_[a-zA-Z0-9_]+$/)
    .optional(),
  paymentAmount: z.int().positive().optional(),
  sourceChargeId: z
    .string()
    .regex(/^ch_[a-zA-Z0-9]+$/)
    .optional(),
  routingDigest: z.hash("sha256").optional(),
  paystack: z
    .strictObject({
      scope: z.strictObject({
        marketplace: z.string().min(1).max(256),
        account: z.string().regex(/^[1-9][0-9]*$/),
        environment: z.enum(["test", "live"]),
      }),
      paymentId: z.string().regex(/^[1-9][0-9]{0,19}$/),
      transactionReference: z.string().regex(/^[a-zA-Z0-9.=-]{1,100}$/),
      paymentAmount: z.int().positive(),
      routingDigest: z.hash("sha256"),
      refundReference: z.hash("sha256"),
    })
    .optional(),
  flutterwave: z
    .strictObject({
      scope: z.strictObject({
        marketplace: z.string().min(1).max(256),
        account: z.string().min(1).max(256),
        environment: z.enum(["test", "live"]),
      }),
      paymentId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
      transactionReference: z.string().regex(/^[a-zA-Z0-9-]{6,42}$/),
      paymentAmount: z.int().positive(),
      routingDigest: z.hash("sha256"),
      refundRequestId: z.string().regex(/^refund-[a-f0-9]{64}$/),
      reason: z.enum([
        "duplicate",
        "fraudulent",
        "requested_by_customer",
        "expired_uncaptured_charge",
      ]),
      submittedAt: z.int().positive(),
    })
    .optional(),
  refundId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .optional(),
  providerStatus: z
    .enum([
      "pending",
      "requires_action",
      "succeeded",
      "failed",
      "canceled",
      "processing",
      "needs-attention",
      "processed",
      "completed",
      "cancelled",
      "new",
    ])
    .optional(),
  sellerRecoveries: z
    .array(
      z.strictObject({
        sellerId: z.string().min(1).max(256),
        transferId: z.string().regex(/^tr_[a-zA-Z0-9]+$/),
        reversalId: z.string().regex(/^trr_[a-zA-Z0-9]+$/),
        amount: z.int().positive(),
        actor: z.string().min(1).max(256),
        observedAt: z.int().positive(),
      }),
    )
    .max(100)
    .optional(),
  createdAt: z.int().positive(),
  updatedAt: z.int().positive(),
});
type Entry = z.infer<typeof marketplaceRefundLedgerSchema>["entries"][number];
type Row = Awaited<ReturnType<StorageOps["getDocument"]>>;
type RefundStatusView = {
  requestId: string;
  status: string;
  amount: number;
  currency: string;
  actor: string;
  exposureAcknowledged: boolean;
  sellerRecovery: Entry["allocation"]["sellers"];
  sellerRecoveryStatus:
    | "manual_review_required"
    | "not_required"
    | "partially_recorded"
    | "recorded";
  providerStatus?: string;
  refundId?: string;
  restocked?: { actor: string; at: number };
  notice?: { state: "pending" | "sending" | "retry" | "sent"; attempts: number };
};
function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function requestKey(orderId: string, requestId: string) {
  return `refund-${hash(JSON.stringify([orderId, requestId]))}`;
}
function ledgerId(orderId: string) {
  return `refund-ledger-${hash(orderId)}`;
}
function dispatchId(orderId: string, requestId: string) {
  return `refund-dispatch-${hash(JSON.stringify([orderId, requestId]))}`;
}

/** Lock the paid checkout and validate the complete reservation ledger before each transition. */
async function withReservation<T>(
  identity: z.infer<typeof identitySchema>,
  action: (
    entry: Entry,
    row: Row,
    attempt: NonNullable<Row>,
    order: NonNullable<Row>,
    tx: StorageOps,
  ) => Promise<T>,
): Promise<T> {
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, identity.orderId);
  const attemptId = z.string().min(1).safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !attemptId.success) {
    throw new CmsError("Refund reservation not found.", "NOT_FOUND");
  }
  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, attemptId.data);
    const order = await tx.getDocument(orderCollection.name, identity.orderId);
    const stored = await tx.getDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId(identity.orderId),
    );
    const ledger = marketplaceRefundLedgerSchema.safeParse(stored?.doc.ledger);
    if (
      !attempt ||
      attempt.deletedAt ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== attemptId.data ||
      !stored ||
      stored.deletedAt ||
      stored.doc.orderId !== identity.orderId ||
      !ledger.success ||
      ledger.data.orderId !== identity.orderId
    ) {
      throw new CmsError("Refund reservation not found.", "NOT_FOUND");
    }
    const entry = ledger.data.entries.find((item) => item.requestId === identity.requestId);
    if (!entry) {
      throw new CmsError("Refund reservation not found.", "NOT_FOUND");
    }
    const verified = await reserveMarketplaceRefund({
      orderId: identity.orderId,
      requestId: identity.requestId,
      actor: entry.actor,
      exposureAcknowledged: entry.exposureAcknowledged,
      selection: entry.selection,
    });
    if (
      !verified.duplicate ||
      verified.amount !== entry.allocation.amount ||
      verified.currency !== entry.allocation.currency
    ) {
      throw new CmsError("Refund reservation is inconsistent.", "CONFLICT");
    }
    const row = await tx.getDocument(
      marketplaceRefundDispatchCollection.name,
      dispatchId(identity.orderId, identity.requestId),
    );
    return action(entry, row, attempt, order, tx);
  });
}

function parseDispatch(row: NonNullable<Row>, entry: Entry, orderId: string, requestId: string) {
  const parsed = dispatchSchema.safeParse(row.doc.dispatch);
  if (
    row.deletedAt ||
    !parsed.success ||
    parsed.data.orderId !== orderId ||
    parsed.data.requestId !== requestId ||
    parsed.data.reservationDigest !== entry.digest ||
    parsed.data.actor !== entry.actor ||
    parsed.data.amount !== entry.allocation.amount ||
    parsed.data.currency !== entry.allocation.currency ||
    parsed.data.requestKey !== requestKey(orderId, requestId)
  ) {
    throw new CmsError("Refund dispatch is inconsistent.", "CONFLICT");
  }
  const dispatch = parsed.data;
  const recoveries = dispatch.sellerRecoveries ?? [];
  if (
    new Set(recoveries.map(({ sellerId }) => sellerId)).size !== recoveries.length ||
    new Set(recoveries.map(({ reversalId }) => reversalId)).size !== recoveries.length ||
    recoveries.some(
      (recovery) =>
        !entry.allocation.sellers.some(
          (seller) => seller.sellerId === recovery.sellerId && seller.recovery === recovery.amount,
        ),
    ) ||
    (recoveries.length > 0 &&
      (dispatch.paystack ||
        dispatch.flutterwave ||
        dispatch.status !== "observed" ||
        dispatch.providerStatus !== "succeeded"))
  ) {
    throw new CmsError("Seller recovery evidence is inconsistent.", "CONFLICT");
  }
  const evidence = [
    dispatch.scope,
    dispatch.paymentIntentId,
    dispatch.paymentAmount,
    dispatch.sourceChargeId,
    dispatch.routingDigest,
  ];
  const stripeEvidence = evidence.every((item) => item !== undefined) && !dispatch.paystack;
  const noStripeEvidence = evidence.every((item) => item === undefined);
  const hasEvidence =
    (stripeEvidence && !dispatch.flutterwave) ||
    (noStripeEvidence && Boolean(dispatch.paystack) !== Boolean(dispatch.flutterwave));
  const noEvidence = noStripeEvidence && !dispatch.paystack && !dispatch.flutterwave;
  const hasObservation = Boolean(dispatch.refundId && dispatch.providerStatus);
  const noObservation = !dispatch.refundId && !dispatch.providerStatus;
  if (
    (dispatch.status === "claimed" && (!noEvidence || !noObservation)) ||
    ((dispatch.status === "dispatching" || dispatch.status === "not_started") &&
      (!hasEvidence || !noObservation)) ||
    (dispatch.status === "unknown" && ((!hasEvidence && !noEvidence) || !noObservation)) ||
    (dispatch.status === "observed" && (!hasEvidence || !hasObservation)) ||
    (dispatch.paymentAmount !== undefined && dispatch.amount > dispatch.paymentAmount) ||
    (dispatch.paystack && dispatch.amount > dispatch.paystack.paymentAmount) ||
    (dispatch.flutterwave && dispatch.amount > dispatch.flutterwave.paymentAmount) ||
    (dispatch.refundId && dispatch.paystack && !/^[1-9][0-9]{0,19}$/.test(dispatch.refundId)) ||
    (dispatch.refundId && stripeEvidence && !/^re_[a-zA-Z0-9]+$/.test(dispatch.refundId)) ||
    (dispatch.flutterwave &&
      dispatch.refundId &&
      !/^[a-zA-Z0-9_-]{1,128}$/.test(dispatch.refundId)) ||
    (dispatch.providerStatus &&
      dispatch.paystack &&
      !["pending", "processing", "needs-attention", "failed", "processed"].includes(
        dispatch.providerStatus,
      )) ||
    (dispatch.providerStatus &&
      stripeEvidence &&
      !["pending", "requires_action", "succeeded", "failed", "canceled"].includes(
        dispatch.providerStatus,
      )) ||
    (dispatch.providerStatus &&
      dispatch.flutterwave &&
      ![
        "pending",
        "requires_action",
        "succeeded",
        "failed",
        "cancelled",
        "completed",
        "new",
      ].includes(dispatch.providerStatus))
  ) {
    throw new CmsError("Refund dispatch is inconsistent.", "CONFLICT");
  }
  return parsed.data;
}

export function isConfirmedMarketplaceRefundStatus(
  provider: "stripe" | "paystack" | "flutterwave",
  providerStatus: string | undefined,
) {
  if (provider === "paystack") {
    return providerStatus === "processed";
  }
  if (provider === "flutterwave") {
    // v4 lists `completed` as a status but does not define it as final; keep it for reconciliation.
    return providerStatus === "succeeded";
  }
  return providerStatus === "succeeded";
}

function isConfirmedRefundStatus(dispatch: z.infer<typeof dispatchSchema>) {
  const provider = dispatch.paystack ? "paystack" : dispatch.flutterwave ? "flutterwave" : "stripe";
  return isConfirmedMarketplaceRefundStatus(provider, dispatch.providerStatus);
}

/** Apply confirmed customer refund totals atomically with the provider observation. */
async function updateOrderRefundSummary(
  tx: StorageOps,
  order: NonNullable<Row>,
  replacement: z.infer<typeof dispatchSchema>,
) {
  const ledgerRow = await tx.getDocument(
    marketplaceRefundLedgerCollection.name,
    ledgerId(replacement.orderId),
  );
  const ledger = marketplaceRefundLedgerSchema.safeParse(ledgerRow?.doc.ledger);
  if (
    !ledgerRow ||
    ledgerRow.deletedAt ||
    ledgerRow.doc.orderId !== replacement.orderId ||
    !ledger.success ||
    ledger.data.orderId !== replacement.orderId
  ) {
    throw new Error("Refund summary ledger is inconsistent");
  }
  const ids = ledger.data.entries.map((entry) => dispatchId(replacement.orderId, entry.requestId));
  const rows = await tx.getDocuments(marketplaceRefundDispatchCollection.name, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  let before = 0n;
  let after = 0n;
  const refundIds = new Set<string>();
  let replaced = false;
  for (const entry of ledger.data.entries) {
    const row = byId.get(dispatchId(replacement.orderId, entry.requestId));
    if (!row) {
      continue;
    }
    const current = parseDispatch(row, entry, replacement.orderId, entry.requestId);
    if (current.status === "observed" && isConfirmedRefundStatus(current)) {
      before += BigInt(current.amount);
    }
    const next = entry.requestId === replacement.requestId ? replacement : current;
    if (entry.requestId === replacement.requestId) {
      replaced = true;
    }
    if (next.refundId) {
      if (refundIds.has(next.refundId)) {
        throw new Error("Refund identity is duplicated");
      }
      refundIds.add(next.refundId);
    }
    if (next.status === "observed" && isConfirmedRefundStatus(next)) {
      after += BigInt(next.amount);
    }
  }
  const paymentAmount = z.int().positive().parse(order.doc.amount);
  if (!replaced || before > BigInt(paymentAmount) || after > BigInt(paymentAmount)) {
    throw new Error("Refund summary exceeds the payment");
  }
  const priorAmount = order.doc.marketplaceRefundedAmount;
  if (priorAmount === undefined || priorAmount === null) {
    if (order.doc.paymentStatus !== "paid") {
      throw new Error("Refund summary requires reconciliation");
    }
  } else if (!Number.isSafeInteger(priorAmount) || priorAmount !== Number(before)) {
    throw new Error("Refund summary is inconsistent");
  }
  const priorStatus =
    before === 0n ? "paid" : before === BigInt(paymentAmount) ? "refunded" : "partially_refunded";
  if (
    priorAmount !== undefined &&
    priorAmount !== null &&
    order.doc.paymentStatus !== priorStatus
  ) {
    throw new Error("Refund payment status is inconsistent");
  }
  const paymentStatus =
    after === 0n ? "paid" : after === BigInt(paymentAmount) ? "refunded" : "partially_refunded";
  const status = ["paid", "partially_refunded", "refunded"].includes(String(order.doc.status))
    ? paymentStatus
    : order.doc.status;
  if (
    priorAmount === Number(after) &&
    order.doc.paymentStatus === paymentStatus &&
    order.doc.status === status
  ) {
    return;
  }
  await commitDocument(
    orderCollection.name,
    order.id,
    { ...order.doc, marketplaceRefundedAmount: Number(after), paymentStatus, status },
    {
      ctx: context,
      actor: "tancommerce-refund-dispatch",
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
}

/** Internal only. This local claim does not prove submission or authorize a provider call. */
export async function claimMarketplaceRefundDispatch(value: z.input<typeof identitySchema>) {
  const parsed = identitySchema.parse(value);
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  return withReservation(identity, async (entry, row) => {
    if (row) {
      parseDispatch(row, entry, identity.orderId, identity.requestId);
      return { status: "needs_reconciliation" as const };
    }
    if (entry.allocation.amount === 0) {
      return { status: "no_provider_required" as const };
    }
    const token = randomBytes(32).toString("hex");
    const now = Date.now();
    const dispatch = {
      ...identity,
      reservationDigest: entry.digest,
      actor: entry.actor,
      requestKey: requestKey(identity.orderId, identity.requestId),
      amount: entry.allocation.amount,
      currency: entry.allocation.currency,
      tokenHash: hash(token),
      status: "claimed",
      createdAt: now,
      updatedAt: now,
    };
    await commitDocument(
      marketplaceRefundDispatchCollection.name,
      dispatchId(identity.orderId, identity.requestId),
      { dispatch, published: false },
      {
        ctx: context,
        actor: "tancommerce-refund-dispatch",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    return {
      status: "claimed" as const,
      token,
      requestKey: dispatch.requestKey,
      amount: dispatch.amount,
      currency: dispatch.currency,
    };
  });
}

/** Mark an uncertain submission without authorizing a retry; the token is never stored. */
export async function markMarketplaceRefundUnknown(
  value: z.input<typeof identitySchema> & { token: string },
) {
  const parsed = identitySchema.parse({ orderId: value.orderId, requestId: value.requestId });
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  const token = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(value.token);
  return withReservation(identity, async (entry, row) => {
    if (!row) {
      return false;
    }
    const dispatch = parseDispatch(row, entry, identity.orderId, identity.requestId);
    if (
      dispatch.status !== "claimed" ||
      !timingSafeEqual(Buffer.from(dispatch.tokenHash, "hex"), Buffer.from(hash(token), "hex"))
    ) {
      return false;
    }
    await commitDocument(
      marketplaceRefundDispatchCollection.name,
      row.id,
      { ...row.doc, dispatch: { ...dispatch, status: "unknown", updatedAt: Date.now() } },
      {
        ctx: context,
        actor: "tancommerce-refund-dispatch",
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return true;
  });
}

function sellerRecoveryStatus(entry: Entry, dispatch: z.infer<typeof dispatchSchema> | null) {
  const required = entry.allocation.sellers.filter(({ recovery }) => recovery > 0);
  const count = dispatch?.sellerRecoveries?.length ?? 0;
  if (!required.length) {
    return "not_required" as const;
  }
  if (!count) {
    return "manual_review_required" as const;
  }
  return count === required.length ? ("recorded" as const) : ("partially_recorded" as const);
}

/**
 * Record an externally completed Stripe reversal. The host must authorize the
 * actor and independently attest that this reversal belongs to this refund.
 * This function never creates a transfer reversal.
 */
export async function recordStripeMarketplaceSellerRecovery(value: {
  orderId: string;
  requestId: string;
  sellerId: string;
  reversalId: string;
  scope: PaymentProviderScope;
  secretKey: string;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    requestId: string;
    sellerId: string;
    refundId: string;
    reversalId: string;
    amount: number;
    currency: string;
  }) => string | null | Promise<string | null>;
}) {
  const input = { ...value, scope: { ...value.scope } };
  const identity = identitySchema.safeParse({ orderId: input.orderId, requestId: input.requestId });
  const scope = scopeSchema.safeParse(input.scope);
  if (
    !identity.success ||
    !scope.success ||
    !/^trr_[a-zA-Z0-9]+$/.test(input.reversalId) ||
    !input.sellerId ||
    input.sellerId.length > 256
  ) {
    return { status: "ineligible" as const };
  }
  const identityData = { ...identity.data, requestId: identity.data.requestId.toLowerCase() };
  const scopeData = scope.data;

  async function inspect(
    tx: StorageOps,
    entry: Entry,
    row: Row,
    attempt: NonNullable<Row>,
    order: NonNullable<Row>,
  ) {
    if (!row) {
      return null;
    }
    const dispatch = parseDispatch(row, entry, identityData.orderId, identityData.requestId);
    const payment = refundPayment(attempt, order, scopeData);
    const seller = entry.allocation.sellers.find(({ sellerId }) => sellerId === input.sellerId);
    if (
      !samePayment(dispatch, payment) ||
      dispatch.status !== "observed" ||
      dispatch.providerStatus !== "succeeded" ||
      !dispatch.refundId ||
      !seller?.recovery
    ) {
      return null;
    }
    const actor = await input.authorize({
      transaction: tx,
      orderId: identityData.orderId,
      requestId: identityData.requestId,
      sellerId: input.sellerId,
      refundId: dispatch.refundId,
      reversalId: input.reversalId,
      amount: seller.recovery,
      currency: dispatch.currency,
    });
    if (!idForRecovery(actor)) {
      return null;
    }
    const route = readStripeMarketplaceRouting(
      attempt.doc,
      z.string().min(1).parse(order.doc.checkoutAttemptId),
      scopeData,
    );
    const original = route.sellers.find(({ sellerId }) => sellerId === input.sellerId);
    if (!original || seller.recovery > original.amount) {
      return null;
    }
    const transfer = await readStripeSellerRecoveryTransfer({
      transaction: tx,
      orderId: identityData.orderId,
      checkoutId: z.string().min(1).parse(order.doc.checkoutAttemptId),
      sellerId: input.sellerId,
      marketplaceId: scopeData.marketplace,
      amount: original.amount,
      currency: dispatch.currency,
      attempt: attempt.doc,
      order: order.doc,
    });
    if (!transfer || JSON.stringify(transfer.scope) !== JSON.stringify(scopeData)) {
      return null;
    }
    return { dispatch, transfer, actor, amount: seller.recovery };
  }

  try {
    const initial = await withReservation(identityData, async (entry, row, attempt, order, tx) =>
      inspect(tx, entry, row, attempt, order),
    );
    if (!initial) {
      return { status: "ineligible" as const };
    }
    const observation = await inspectStripeTransferReversal({
      ...initial.transfer,
      secretKey: input.secretKey,
      reversalId: input.reversalId,
      expectedAmount: initial.amount,
    });
    if (observation.status !== "observed") {
      return { status: "unavailable" as const };
    }
    return await withReservation(identityData, async (entry, row, attempt, order, tx) => {
      const current = await inspect(tx, entry, row, attempt, order);
      if (
        !current ||
        !row ||
        current.amount !== observation.amount ||
        current.dispatch.refundId !== initial.dispatch.refundId ||
        JSON.stringify(current.transfer) !== JSON.stringify(initial.transfer)
      ) {
        return { status: "ineligible" as const };
      }
      const existing = current.dispatch.sellerRecoveries ?? [];
      const prior = existing.find(({ sellerId }) => sellerId === input.sellerId);
      if (prior) {
        return prior.reversalId === input.reversalId
          ? { status: "recorded" as const, duplicate: true }
          : { status: "conflict" as const };
      }
      const ledgerRow = await tx.getDocument(
        marketplaceRefundLedgerCollection.name,
        ledgerId(identityData.orderId),
      );
      const ledger = marketplaceRefundLedgerSchema.safeParse(ledgerRow?.doc.ledger);
      if (!ledgerRow || !ledger.success) {
        return { status: "unavailable" as const };
      }
      const rows = await tx.getDocuments(
        marketplaceRefundDispatchCollection.name,
        ledger.data.entries.map(({ requestId }) => dispatchId(identityData.orderId, requestId)),
      );
      for (const other of rows) {
        const otherEntry = ledger.data.entries.find(
          ({ requestId }) => dispatchId(identityData.orderId, requestId) === other.id,
        );
        if (!otherEntry) {
          return { status: "unavailable" as const };
        }
        const saved = parseDispatch(other, otherEntry, identityData.orderId, otherEntry.requestId);
        if (saved.sellerRecoveries?.some(({ reversalId }) => reversalId === input.reversalId)) {
          return { status: "conflict" as const };
        }
      }
      // Serialize association changes on the shared order refund ledger.
      await putTransactionalDocument({
        tx,
        collection: marketplaceRefundLedgerCollection.name,
        id: ledgerRow.id,
        title: ledgerRow.id,
        existing: ledgerRow,
        expectedRevision: z.int().positive().parse(ledgerRow.doc._revision),
        document: { ledger: ledger.data, published: false },
      });
      await putTransactionalDocument({
        tx,
        collection: marketplaceRefundDispatchCollection.name,
        id: row.id,
        title: row.id,
        existing: row,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        document: {
          dispatch: {
            ...current.dispatch,
            sellerRecoveries: [
              ...existing,
              {
                sellerId: input.sellerId,
                transferId: current.transfer.transferId,
                reversalId: input.reversalId,
                amount: current.amount,
                actor: current.actor,
                observedAt: Date.now(),
              },
            ],
            updatedAt: Date.now(),
          },
          published: false,
        },
      });
      return { status: "recorded" as const, duplicate: false };
    });
  } catch {
    return { status: "unavailable" as const };
  }
}

function idForRecovery(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

/** Resolve and authorize the stored selection under the same transaction as the read. */
export async function readMarketplaceRefundStatus(value: {
  orderId: string;
  requestId: string;
  authorize: (input: {
    transaction: StorageOps;
    selection: Entry["selection"];
    exposureAcknowledged: boolean;
  }) => boolean | Promise<boolean>;
}) {
  const parsed = identitySchema.parse({ orderId: value.orderId, requestId: value.requestId });
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  return withReservation(identity, async (entry, row, _attempt, _order, transaction) => {
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction,
          selection: structuredClone(entry.selection),
          exposureAcknowledged: entry.exposureAcknowledged,
        })) === true;
    } catch {
      throw new CmsError("Marketplace refund authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Refund reservation not found.", "NOT_FOUND");
    }
    const dispatch = row ? parseDispatch(row, entry, identity.orderId, identity.requestId) : null;
    const result: RefundStatusView = {
      requestId: identity.requestId,
      status:
        dispatch?.status ?? (entry.allocation.amount === 0 ? "no_provider_required" : "reserved"),
      amount: entry.allocation.amount,
      currency: entry.allocation.currency,
      actor: entry.actor,
      exposureAcknowledged: entry.exposureAcknowledged,
      sellerRecovery: structuredClone(entry.allocation.sellers),
      sellerRecoveryStatus: sellerRecoveryStatus(entry, dispatch),
    };
    if (entry.restocked) {
      result.restocked = entry.restocked;
    }
    if (entry.notice) {
      result.notice = { state: entry.notice.state, attempts: entry.notice.attempts };
    }
    if (dispatch?.providerStatus) {
      result.providerStatus = dispatch.providerStatus;
    }
    if (dispatch?.refundId) {
      result.refundId = dispatch.refundId;
    }
    return result;
  });
}

/** Authorized, atomic inventory restoration for a confirmed refund or zero-value return. */
export async function restockMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  actor: string;
  authorize: (input: {
    transaction: StorageOps;
    selection: Entry["selection"];
    exposureAcknowledged: boolean;
  }) => boolean | Promise<boolean>;
}) {
  const parsed = identitySchema.parse({ orderId: value.orderId, requestId: value.requestId });
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  const actor = z
    .string()
    .min(1)
    .max(256)
    .refine((v) => v === v.trim())
    .parse(value.actor);
  return withReservation(identity, async (entry, dispatchRow, attempt, _order, transaction) => {
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction,
          selection: structuredClone(entry.selection),
          exposureAcknowledged: entry.exposureAcknowledged,
        })) === true;
    } catch {
      throw new CmsError("Marketplace refund authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Refund reservation not found.", "NOT_FOUND");
    }
    if (entry.restocked) {
      return { status: "restocked" as const, duplicate: true };
    }
    if (entry.allocation.amount > 0) {
      const dispatch =
        dispatchRow && parseDispatch(dispatchRow, entry, identity.orderId, identity.requestId);
      if (!dispatch || dispatch.status !== "observed" || !isConfirmedRefundStatus(dispatch)) {
        throw new CmsError("Refund has not been confirmed.", "CONFLICT");
      }
    } else if (dispatchRow) {
      throw new CmsError("Refund dispatch is inconsistent.", "CONFLICT");
    }
    if (readReservation(attempt.doc).reservationState !== "consumed") {
      throw new CmsError("Original stock allocation is unavailable.", "CONFLICT");
    }
    const effects = z.array(z.string()).safeParse(attempt.doc.completedEffects);
    if (!effects.success) {
      throw new CmsError("Original stock allocation is unavailable.", "CONFLICT");
    }
    const tracked = new Set(
      effects.data
        .filter((effect) => effect.startsWith("inventory:"))
        .map((effect) => effect.slice(10)),
    );
    const quantities = new Map<string, number>();
    for (const unit of entry.allocation.units) {
      if (!tracked.has(unit.lineId)) {
        continue;
      }
      const quantity = (quantities.get(unit.lineId) ?? 0) + unit.end - unit.start;
      if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw new CmsError("Refund units are inconsistent.", "CONFLICT");
      }
      quantities.set(unit.lineId, quantity);
    }
    const ids = [...quantities.keys()].sort();
    const rows = await transaction.getDocuments(productVariantCollection.name, ids);
    if (rows.length !== ids.length) {
      throw new CmsError("Refund inventory is unavailable.", "CONFLICT");
    }
    for (const row of rows) {
      const inventory = z.int().nonnegative().safeParse(row.doc.inventory);
      const quantity = quantities.get(row.id);
      if (
        row.deletedAt ||
        (row.doc.trackInventory !== undefined && row.doc.trackInventory !== true) ||
        !inventory.success ||
        !quantity ||
        !Number.isSafeInteger(inventory.data + quantity)
      ) {
        throw new CmsError("Refund inventory is unavailable.", "CONFLICT");
      }
      await commitDocument(
        productVariantCollection.name,
        row.id,
        { ...row.doc, inventory: inventory.data + quantity },
        {
          ctx: context,
          actor,
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
    }
    const ledgerRow = await transaction.getDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId(identity.orderId),
    );
    const ledger = marketplaceRefundLedgerSchema.parse(ledgerRow?.doc.ledger);
    const target = ledger.entries.find((item) => item.requestId === identity.requestId);
    if (
      !ledgerRow ||
      ledgerRow.deletedAt ||
      !target ||
      target.digest !== entry.digest ||
      target.restocked
    ) {
      throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
    }
    target.restocked = { actor, at: Date.now() };
    await commitDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerRow.id,
      { ...ledgerRow.doc, ledger },
      {
        ctx: context,
        actor,
        expectedRevision: z.int().positive().parse(ledgerRow.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { status: "restocked" as const, duplicate: false };
  });
}

/** Request a customer notice under the current staff grant; no delivery occurs here. */
export async function requestMarketplaceRefundNotice(value: {
  orderId: string;
  requestId: string;
  actor: string;
  authorize: (input: {
    transaction: StorageOps;
    selection: Entry["selection"];
    exposureAcknowledged: boolean;
  }) => boolean | Promise<boolean>;
}) {
  const parsed = identitySchema.parse({ orderId: value.orderId, requestId: value.requestId });
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  const actor = z
    .string()
    .min(1)
    .max(256)
    .refine((v) => v === v.trim())
    .parse(value.actor);
  return withReservation(identity, async (entry, _dispatch, _attempt, _order, tx) => {
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction: tx,
          selection: structuredClone(entry.selection),
          exposureAcknowledged: entry.exposureAcknowledged,
        })) === true;
    } catch {
      throw new CmsError("Marketplace refund authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Refund reservation not found.", "NOT_FOUND");
    }
    if (entry.allocation.amount === 0) {
      throw new CmsError("No customer refund requires notification.", "CONFLICT");
    }
    if (entry.notice) {
      return { status: entry.notice.state, duplicate: true };
    }
    const row = await tx.getDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId(identity.orderId),
    );
    const ledger = marketplaceRefundLedgerSchema.parse(row?.doc.ledger);
    const target = ledger.entries.find((item) => item.requestId === identity.requestId);
    if (!row || row.deletedAt || !target || target.digest !== entry.digest || target.notice) {
      throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
    }
    const now = Date.now();
    target.notice = { actor, state: "pending", attempts: 0, createdAt: now, nextAttemptAt: now };
    await commitDocument(
      marketplaceRefundLedgerCollection.name,
      row.id,
      { ...row.doc, ledger },
      {
        ctx: context,
        actor,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { status: "pending" as const, duplicate: false };
  });
}

/** Trusted worker: the host channel must deduplicate the stable key across retries. */
export async function processMarketplaceRefundNotice(value: {
  orderId: string;
  requestId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
  notify: (input: {
    idempotencyKey: string;
    orderId: string;
    requestId: string;
    amount: number;
    currency: string;
  }) => Promise<void>;
  leaseMs?: number;
  retryAfterMs?: number;
}) {
  const parsed = identitySchema.parse({ orderId: value.orderId, requestId: value.requestId });
  const identity = { ...parsed, requestId: parsed.requestId.toLowerCase() };
  const leaseMs = z
    .int()
    .min(1000)
    .max(3_600_000)
    .parse(value.leaseMs ?? 60_000);
  const retryAfterMs = z
    .int()
    .min(0)
    .max(86_400_000)
    .parse(value.retryAfterMs ?? 30_000);
  const token = randomBytes(32).toString("hex");
  const claim = await withReservation(identity, async (entry, row, _attempt, _order, tx) => {
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction: tx, orderId: identity.orderId })) === true;
    } catch {
      return null;
    }
    if (!allowed || !entry.notice || entry.notice.state === "sent") {
      return null;
    }
    const dispatch = row && parseDispatch(row, entry, identity.orderId, identity.requestId);
    if (!dispatch || dispatch.status !== "observed" || !isConfirmedRefundStatus(dispatch)) {
      return null;
    }
    const now = Date.now();
    if (
      entry.notice.nextAttemptAt > now ||
      (entry.notice.state === "sending" && entry.notice.leaseUntil! > now) ||
      entry.notice.attempts >= 1_000_000
    ) {
      return null;
    }
    const ledgerRow = await tx.getDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId(identity.orderId),
    );
    const ledger = marketplaceRefundLedgerSchema.parse(ledgerRow?.doc.ledger);
    const target = ledger.entries.find((item) => item.requestId === identity.requestId);
    if (
      !ledgerRow ||
      ledgerRow.deletedAt ||
      !target ||
      target.digest !== entry.digest ||
      !target.notice
    ) {
      throw new Error("Refund notice state is inconsistent");
    }
    target.notice = {
      ...target.notice,
      state: "sending",
      attempts: target.notice.attempts + 1,
      leaseHash: hash(token),
      leaseUntil: now + leaseMs,
    };
    await commitDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerRow.id,
      { ...ledgerRow.doc, ledger },
      {
        ctx: context,
        actor: "tancommerce-refund-notice",
        expectedRevision: z.int().positive().parse(ledgerRow.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { amount: entry.allocation.amount, currency: entry.allocation.currency };
  });
  if (!claim) {
    return { status: "unavailable" as const };
  }
  let sent = false;
  try {
    await value.notify({
      idempotencyKey: `refund-notice-${hash(JSON.stringify([identity.orderId, identity.requestId]))}`,
      ...identity,
      ...claim,
    });
    sent = true;
  } catch {
    /* Retry using the same delivery key, without recording channel errors. */
  }
  const saved = await withReservation(identity, async (entry, _row, _attempt, _order, tx) => {
    const notice = entry.notice;
    if (
      !notice ||
      notice.state !== "sending" ||
      !notice.leaseHash ||
      !timingSafeEqual(Buffer.from(notice.leaseHash, "hex"), Buffer.from(hash(token), "hex"))
    ) {
      return false;
    }
    const ledgerRow = await tx.getDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId(identity.orderId),
    );
    const ledger = marketplaceRefundLedgerSchema.parse(ledgerRow?.doc.ledger);
    const target = ledger.entries.find((item) => item.requestId === identity.requestId);
    if (
      !ledgerRow ||
      ledgerRow.deletedAt ||
      !target ||
      !target.notice ||
      target.digest !== entry.digest
    ) {
      return false;
    }
    const now = Date.now();
    target.notice = {
      actor: notice.actor,
      attempts: notice.attempts,
      createdAt: notice.createdAt,
      state: sent ? "sent" : "retry",
      nextAttemptAt: sent
        ? Number.MAX_SAFE_INTEGER
        : now + Math.min(3_600_000, retryAfterMs * 2 ** Math.min(notice.attempts - 1, 7)),
      ...(sent && { sentAt: now }),
    };
    await commitDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerRow.id,
      { ...ledgerRow.doc, ledger },
      {
        ctx: context,
        actor: "tancommerce-refund-notice",
        expectedRevision: z.int().positive().parse(ledgerRow.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return true;
  });
  return saved
    ? { status: sent ? ("sent" as const) : ("retry" as const) }
    : { status: "lease_lost" as const };
}

const scopeSchema = z.strictObject({
  marketplace: z.string().min(1).max(256),
  account: z.string().min(1).max(256),
  environment: z.enum(["test", "live"]),
});
function refundPayment(
  attempt: NonNullable<Row>,
  order: NonNullable<Row>,
  scope: PaymentProviderScope,
) {
  assertStripeIdentity(attempt.doc);
  const checkoutId = z.string().min(1).parse(order.doc.checkoutAttemptId);
  const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
  const paymentIntentId = z
    .string()
    .regex(/^pi_[a-zA-Z0-9_]+$/)
    .parse(order.doc.stripePaymentIntentId);
  const paymentAmount = z.int().positive().parse(order.doc.amount);
  if (attempt.doc.stripeAccountId !== scope.account || order.doc.currency !== route.currency) {
    throw new Error("Refund payment identity is inconsistent");
  }
  return {
    scope,
    paymentIntentId,
    paymentAmount,
    currency: route.currency,
    transferGroup: route.transferGroup,
    routingDigest: hash(JSON.stringify(attempt.doc.marketplaceRouting)),
  };
}
function tokenMatches(dispatch: z.infer<typeof dispatchSchema>, token: string) {
  return (
    /^[a-f0-9]{64}$/.test(token) &&
    timingSafeEqual(Buffer.from(dispatch.tokenHash, "hex"), Buffer.from(hash(token), "hex"))
  );
}
function samePayment(
  dispatch: z.infer<typeof dispatchSchema>,
  payment: ReturnType<typeof refundPayment>,
) {
  return (
    JSON.stringify(dispatch.scope) === JSON.stringify(payment.scope) &&
    dispatch.paymentIntentId === payment.paymentIntentId &&
    dispatch.paymentAmount === payment.paymentAmount &&
    dispatch.currency === payment.currency &&
    dispatch.routingDigest === payment.routingDigest
  );
}

/** Trusted Paystack account binding and provider operations supplied by the server host. */
export type PaystackMarketplaceRefundAdapter = {
  scope: PaymentProviderScope;
  verify: (input: { reference: string; amount: { amount: number; currency: string } }) => Promise<
    | { status: "unresolved" }
    | {
        status: "verified_paid";
        reference: string;
        paymentId: string;
        amount: { amount: number; currency: string };
      }
  >;
  submitOnce: (
    input: PaystackRefundRequest,
  ) => Promise<PaystackRefundObservation | { status: "not_started" | "unknown" }>;
  inspect: (
    input: PaystackRefundRequest,
  ) => Promise<PaystackRefundObservation | { status: "unresolved" }>;
};
type PaystackRefundRequest = {
  transactionId: string;
  transactionReference: string;
  amount: { amount: number; currency: string };
  requestKey: string;
};
type PaystackRefundObservation = {
  status: "observed";
  refundId: string;
  providerStatus: "pending" | "processing" | "needs-attention" | "failed" | "processed";
  reference: string;
};
const paystackObservationSchema = z.strictObject({
  status: z.literal("observed"),
  refundId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  providerStatus: z.enum(["pending", "processing", "needs-attention", "failed", "processed"]),
  reference: z.hash("sha256"),
});
function paystackRefundReference(scope: PaymentProviderScope, key: string) {
  return hash(
    JSON.stringify([
      "tancommerce-paystack-refund-v1",
      scope.marketplace,
      scope.account,
      scope.environment,
      key,
    ]),
  );
}
export function paystackRefundPayment(
  attempt: NonNullable<Row>,
  order: NonNullable<Row>,
  scope: PaymentProviderScope,
) {
  const checkoutId = z
    .string()
    .regex(/^checkout-[a-f0-9]{64}$/)
    .parse(order.doc.checkoutAttemptId);
  const route = readPaystackMarketplaceRouting(attempt.doc, checkoutId, scope);
  const attemptState = providerAttemptSchema.parse(attempt.doc.providerAttempt);
  assertProviderAttemptIdentity(attempt.doc, attemptState);
  const payment = z
    .strictObject({
      provider: z.literal("paystack"),
      account: z.string(),
      environment: z.enum(["test", "live"]),
      paymentId: z.string().regex(/^[1-9][0-9]{0,19}$/),
    })
    .parse(order.doc.providerPaymentIdentity);
  const amount = z.int().positive().parse(order.doc.amount);
  if (
    attemptState.provider !== "paystack" ||
    JSON.stringify(attemptState.scope) !== JSON.stringify(scope) ||
    payment.account !== scope.account ||
    payment.environment !== scope.environment ||
    order.doc.currency !== route.currency ||
    amount !== route.payableAmount ||
    order.doc.providerPaymentKey !==
      hash(JSON.stringify(["paystack", scope.account, scope.environment, payment.paymentId])) ||
    !z
      .string()
      .regex(/^provider-event-[a-f0-9]{64}$/)
      .safeParse(order.doc.marketplaceSettlementEventId).success
  ) {
    throw new Error("Refund payment identity is inconsistent");
  }
  return {
    scope,
    paymentId: payment.paymentId,
    transactionReference: attemptState.reference,
    paymentAmount: amount,
    currency: route.currency,
    routingDigest: hash(JSON.stringify(attempt.doc.marketplaceRouting)),
  };
}
function samePaystackPayment(
  dispatch: z.infer<typeof dispatchSchema>,
  payment: ReturnType<typeof paystackRefundPayment>,
) {
  const { currency, ...expected } = payment;
  return (
    dispatch.currency === currency &&
    !!dispatch.paystack &&
    JSON.stringify(dispatch.paystack) ===
      JSON.stringify({
        ...expected,
        refundReference: paystackRefundReference(payment.scope, dispatch.requestKey),
      })
  );
}
function paystackRequest(dispatch: z.infer<typeof dispatchSchema>): PaystackRefundRequest {
  const evidence = dispatch.paystack;
  if (!evidence) {
    throw new Error("Refund payment identity is unavailable");
  }
  return {
    transactionId: evidence.paymentId,
    transactionReference: evidence.transactionReference,
    amount: { amount: dispatch.amount, currency: dispatch.currency },
    requestKey: dispatch.requestKey,
  };
}

type FlutterwaveRefundRequest = {
  chargeId: string;
  amount: { amount: number; currency: string };
  reason: "duplicate" | "fraudulent" | "requested_by_customer" | "expired_uncaptured_charge";
  requestId: string;
};
type FlutterwaveRefundObservation = {
  status: "observed";
  refundId: string;
  providerStatus:
    | "pending"
    | "requires_action"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "completed"
    | "new";
};
/** Host must bind OAuth credentials and provide fail-closed bounded provider readback. */
export type FlutterwaveMarketplaceRefundAdapter = {
  scope: PaymentProviderScope;
  verify: (input: { reference: string; amount: { amount: number; currency: string } }) => Promise<
    | { status: "unresolved" }
    | {
        status: "verified_paid";
        reference: string;
        paymentId: string;
        amount: { amount: number; currency: string };
      }
  >;
  submitOnce: (
    input: FlutterwaveRefundRequest,
  ) => Promise<FlutterwaveRefundObservation | { status: "not_started" | "unknown" }>;
  inspect: (
    input: FlutterwaveRefundRequest & { refundId: string },
  ) => Promise<FlutterwaveRefundObservation | { status: "unavailable" }>;
  inspectByRequest: (
    input: FlutterwaveRefundRequest & { window: { from: string; to: string } },
  ) => Promise<FlutterwaveRefundObservation | { status: "unresolved" }>;
};
const flutterwaveObservationSchema = z.strictObject({
  status: z.literal("observed"),
  refundId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  providerStatus: z.enum([
    "pending",
    "requires_action",
    "succeeded",
    "failed",
    "cancelled",
    "completed",
    "new",
  ]),
});
function flutterwaveRefundPayment(
  attempt: NonNullable<Row>,
  order: NonNullable<Row>,
  scope: PaymentProviderScope,
) {
  const attemptState = providerAttemptSchema.parse(attempt.doc.providerAttempt);
  assertProviderAttemptIdentity(attempt.doc, attemptState);
  const identity = z
    .strictObject({
      provider: z.literal("flutterwave"),
      account: z.string().min(1),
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
    order.doc.currency !== allocation.currency ||
    amount !== allocation.payableAmount ||
    order.doc.providerPaymentKey !==
      hash(JSON.stringify(["flutterwave", scope.account, scope.environment, identity.paymentId])) ||
    !z
      .string()
      .regex(/^provider-event-[a-f0-9]{64}$/)
      .safeParse(order.doc.marketplaceSettlementEventId).success
  ) {
    throw new Error("Refund payment identity is inconsistent");
  }
  return {
    scope,
    paymentId: identity.paymentId,
    transactionReference: attemptState.reference,
    paymentAmount: amount,
    currency: allocation.currency,
    routingDigest: hash(
      JSON.stringify([attempt.doc.marketplaceRouting ?? null, attempt.doc.marketplaceAllocation]),
    ),
  };
}

function sameFlutterwavePayment(
  dispatch: z.infer<typeof dispatchSchema>,
  payment: ReturnType<typeof flutterwaveRefundPayment>,
) {
  const saved = dispatch.flutterwave;
  return (
    !!saved &&
    dispatch.currency === payment.currency &&
    JSON.stringify(saved.scope) === JSON.stringify(payment.scope) &&
    saved.paymentId === payment.paymentId &&
    saved.transactionReference === payment.transactionReference &&
    saved.paymentAmount === payment.paymentAmount &&
    saved.routingDigest === payment.routingDigest &&
    saved.refundRequestId === dispatch.requestKey &&
    saved.reason === "requested_by_customer"
  );
}

function flutterwaveRequest(dispatch: z.infer<typeof dispatchSchema>): FlutterwaveRefundRequest {
  const evidence = dispatch.flutterwave;
  if (!evidence || evidence.refundRequestId !== dispatch.requestKey) {
    throw new Error("Refund payment identity is unavailable");
  }
  return {
    chargeId: evidence.paymentId,
    amount: { amount: dispatch.amount, currency: dispatch.currency },
    reason: evidence.reason,
    requestId: evidence.refundRequestId,
  };
}

/** Trusted worker: verify the original account-bound payment and persist the refund before submission. */
export async function dispatchClaimedPaystackMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  token: string;
  adapter: PaystackMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success || !/^[a-f0-9]{64}$/.test(value.token)) {
    return { status: "ineligible" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    const found = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (dispatch.status !== "claimed" || !tokenMatches(dispatch, value.token)) {
        return null;
      }
      const payment = paystackRefundPayment(attempt, order, scope.data);
      if (dispatch.currency !== payment.currency || dispatch.amount > payment.paymentAmount) {
        return null;
      }
      return { dispatch, payment };
    });
    if (!found) {
      return { status: "ineligible" as const };
    }
    const verified = await value.adapter.verify({
      reference: found.payment.transactionReference,
      amount: { amount: found.payment.paymentAmount, currency: found.payment.currency },
    });
    if (
      verified.status !== "verified_paid" ||
      verified.reference !== found.payment.transactionReference ||
      verified.paymentId !== found.payment.paymentId ||
      verified.amount.amount !== found.payment.paymentAmount ||
      verified.amount.currency !== found.payment.currency
    ) {
      return { status: "not_started" as const };
    }
    const dispatched = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        current.status !== "claimed" ||
        !tokenMatches(current, value.token) ||
        JSON.stringify(paystackRefundPayment(attempt, order, scope.data)) !==
          JSON.stringify(found.payment)
      ) {
        return null;
      }
      const { currency: _currency, ...payment } = found.payment;
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: "dispatching",
        updatedAt: Date.now(),
        paystack: {
          ...payment,
          refundReference: paystackRefundReference(scope.data, current.requestKey),
        },
      };
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return next;
    });
    if (!dispatched) {
      return { status: "needs_reconciliation" as const };
    }
    let result: Awaited<ReturnType<PaystackMarketplaceRefundAdapter["submitOnce"]>>;
    try {
      result = await value.adapter.submitOnce(paystackRequest(dispatched));
    } catch {
      result = { status: "unknown" };
    }
    const observation = paystackObservationSchema.safeParse(result);
    const valid =
      observation.success && observation.data.reference === dispatched.paystack?.refundReference;
    const saved = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        current.status !== "dispatching" ||
        !tokenMatches(current, value.token) ||
        !samePaystackPayment(current, paystackRefundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: valid ? "observed" : "unknown",
        updatedAt: Date.now(),
      };
      if (valid && observation.success) {
        next.refundId = observation.data.refundId;
        next.providerStatus = observation.data.providerStatus;
        await updateOrderRefundSummary(tx, order, next);
      }
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    return saved && valid && observation.success
      ? observation.data
      : { status: "unknown" as const };
  } catch {
    return { status: "unknown" as const };
  }
}

/** Read-only reconciliation. A missing provider refund never authorizes resubmission. */
export async function reconcilePaystackMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  adapter: PaystackMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success) {
    return { status: "unresolved" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    const saved = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      return ["dispatching", "unknown", "observed"].includes(dispatch.status) &&
        samePaystackPayment(dispatch, paystackRefundPayment(attempt, order, scope.data))
        ? dispatch
        : null;
    });
    if (!saved) {
      return { status: "unresolved" as const };
    }
    const observation = paystackObservationSchema.safeParse(
      await value.adapter.inspect(paystackRequest(saved)),
    );
    if (
      !observation.success ||
      observation.data.reference !== saved.paystack?.refundReference ||
      (saved.refundId && saved.refundId !== observation.data.refundId) ||
      (saved.providerStatus === "processed" && observation.data.providerStatus !== "processed")
    ) {
      return { status: "unresolved" as const };
    }
    const updated = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        JSON.stringify(current) !== JSON.stringify(saved) ||
        !samePaystackPayment(current, paystackRefundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: "observed",
        refundId: observation.data.refundId,
        providerStatus: observation.data.providerStatus,
        updatedAt: Date.now(),
      };
      await updateOrderRefundSummary(tx, order, next);
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    return updated ? observation.data : { status: "unresolved" as const };
  } catch {
    return { status: "unresolved" as const };
  }
}

/** Scheduler entry point for a reservation already authorized by staff. */
export async function processPaystackMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  adapter: PaystackMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success) {
    return { status: "ineligible" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    await withReservation(identity.data, async (_entry, _row, attempt, order) => {
      paystackRefundPayment(attempt, order, scope.data);
    });
    const claim = await claimMarketplaceRefundDispatch(identity.data);
    if (claim.status === "no_provider_required") {
      return claim;
    }
    if (claim.status === "claimed") {
      return await dispatchClaimedPaystackMarketplaceRefund({
        ...identity.data,
        token: claim.token,
        adapter: value.adapter,
      });
    }
    const recovered = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      paystackRefundPayment(attempt, order, scope.data);
      if (dispatch.status !== "claimed" || dispatch.paystack || dispatch.scope) {
        return null;
      }
      const token = randomBytes(32).toString("hex");
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        {
          dispatch: { ...dispatch, tokenHash: hash(token), updatedAt: Date.now() },
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return token;
    });
    if (recovered) {
      return await dispatchClaimedPaystackMarketplaceRefund({
        ...identity.data,
        token: recovered,
        adapter: value.adapter,
      });
    }
    const result = await reconcilePaystackMarketplaceRefund({
      ...identity.data,
      adapter: value.adapter,
    });
    return result.status === "observed" ? result : { status: "needs_reconciliation" as const };
  } catch {
    return { status: "ineligible" as const };
  }
}

/** Commits the immutable provider request identity before making one Flutterwave refund call. */
async function dispatchClaimedFlutterwaveMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  token: string;
  adapter: FlutterwaveMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success || !/^[a-f0-9]{64}$/.test(value.token)) {
    return { status: "ineligible" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    const found = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (dispatch.status !== "claimed" || !tokenMatches(dispatch, value.token)) {
        return null;
      }
      const payment = flutterwaveRefundPayment(attempt, order, scope.data);
      return dispatch.currency === payment.currency && dispatch.amount <= payment.paymentAmount
        ? { dispatch, payment }
        : null;
    });
    if (!found) {
      return { status: "ineligible" as const };
    }
    const verified = await value.adapter.verify({
      reference: found.payment.transactionReference,
      amount: { amount: found.payment.paymentAmount, currency: found.payment.currency },
    });
    if (
      verified.status !== "verified_paid" ||
      verified.reference !== found.payment.transactionReference ||
      verified.paymentId !== found.payment.paymentId ||
      verified.amount.amount !== found.payment.paymentAmount ||
      verified.amount.currency !== found.payment.currency
    ) {
      return { status: "not_started" as const };
    }
    const dispatched = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        current.status !== "claimed" ||
        !tokenMatches(current, value.token) ||
        JSON.stringify(flutterwaveRefundPayment(attempt, order, scope.data)) !==
          JSON.stringify(found.payment)
      ) {
        return null;
      }
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: "dispatching",
        updatedAt: Date.now(),
        flutterwave: {
          scope: scope.data,
          paymentId: found.payment.paymentId,
          transactionReference: found.payment.transactionReference,
          paymentAmount: found.payment.paymentAmount,
          routingDigest: found.payment.routingDigest,
          refundRequestId: current.requestKey,
          reason: "requested_by_customer",
          submittedAt: Date.now(),
        },
      };
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return next;
    });
    if (!dispatched) {
      return { status: "needs_reconciliation" as const };
    }
    let result: Awaited<ReturnType<FlutterwaveMarketplaceRefundAdapter["submitOnce"]>>;
    try {
      result = await value.adapter.submitOnce(flutterwaveRequest(dispatched));
    } catch {
      result = { status: "unknown" };
    }
    const observation = flutterwaveObservationSchema.safeParse(result);
    const saved = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        current.status !== "dispatching" ||
        !tokenMatches(current, value.token) ||
        !sameFlutterwavePayment(current, flutterwaveRefundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: observation.success
          ? "observed"
          : result.status === "not_started"
            ? "not_started"
            : "unknown",
        updatedAt: Date.now(),
      };
      if (observation.success) {
        next.refundId = observation.data.refundId;
        next.providerStatus = observation.data.providerStatus;
        await updateOrderRefundSummary(tx, order, next);
      }
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    if (!saved) {
      return { status: "unknown" as const };
    }
    return observation.success ? observation.data : { status: result.status };
  } catch {
    return { status: "unknown" as const };
  }
}

/** Read-only Flutterwave reconciliation; missing evidence never authorizes a second refund. */
async function reconcileFlutterwaveMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  adapter: FlutterwaveMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success) {
    return { status: "unresolved" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    const found = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      const payment = flutterwaveRefundPayment(attempt, order, scope.data);
      return ["dispatching", "unknown", "observed"].includes(dispatch.status) &&
        sameFlutterwavePayment(dispatch, payment)
        ? { dispatch, payment }
        : null;
    });
    if (!found?.dispatch.flutterwave) {
      return { status: "unresolved" as const };
    }
    const { dispatch, payment } = found;
    const savedFlutterwave = dispatch.flutterwave;
    if (!savedFlutterwave) {
      return { status: "unresolved" as const };
    }
    const verified = await value.adapter.verify({
      reference: payment.transactionReference,
      amount: { amount: payment.paymentAmount, currency: payment.currency },
    });
    if (
      verified.status !== "verified_paid" ||
      verified.reference !== payment.transactionReference ||
      verified.paymentId !== payment.paymentId ||
      verified.amount.amount !== payment.paymentAmount ||
      verified.amount.currency !== payment.currency
    ) {
      return { status: "unresolved" as const };
    }
    const request = flutterwaveRequest(dispatch);
    let result: FlutterwaveRefundObservation | { status: "unavailable" | "unresolved" };
    if (dispatch.refundId) {
      result = await value.adapter.inspect({ ...request, refundId: dispatch.refundId });
    } else {
      const from = new Date(Math.max(0, savedFlutterwave.submittedAt - 5 * 60_000)).toISOString();
      const to = new Date().toISOString();
      if (Date.parse(to) - Date.parse(from) > 90 * 24 * 60 * 60 * 1000) {
        return { status: "unresolved" as const };
      }
      result = await value.adapter.inspectByRequest({ ...request, window: { from, to } });
    }
    const observation = flutterwaveObservationSchema.safeParse(result);
    if (
      !observation.success ||
      (dispatch.refundId && dispatch.refundId !== observation.data.refundId) ||
      (isConfirmedRefundStatus(dispatch) &&
        !isConfirmedMarketplaceRefundStatus("flutterwave", observation.data.providerStatus)) ||
      (["failed", "cancelled"].includes(dispatch.providerStatus ?? "") &&
        !["failed", "cancelled"].includes(observation.data.providerStatus))
    ) {
      return { status: "unresolved" as const };
    }
    const updated = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const current = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        JSON.stringify(current) !== JSON.stringify(dispatch) ||
        !sameFlutterwavePayment(current, flutterwaveRefundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const next: z.infer<typeof dispatchSchema> = {
        ...current,
        status: "observed",
        refundId: observation.data.refundId,
        providerStatus: observation.data.providerStatus,
        updatedAt: Date.now(),
      };
      await updateOrderRefundSummary(tx, order, next);
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: next, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    return updated ? observation.data : { status: "unresolved" as const };
  } catch {
    return { status: "unresolved" as const };
  }
}

/** Rotate only a claim proven to precede submission or explicitly marked not_started by the adapter. */
async function recoverFlutterwaveMarketplaceRefundClaim(value: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.scope);
  if (!identity.success || !scope.success) {
    return { status: "unavailable" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    return await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return { status: "unavailable" as const };
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      const payment = flutterwaveRefundPayment(attempt, order, scope.data);
      const untouchedClaim = dispatch.status === "claimed" && !dispatch.flutterwave;
      const explicitNoStart =
        dispatch.status === "not_started" &&
        !dispatch.refundId &&
        !dispatch.providerStatus &&
        sameFlutterwavePayment(dispatch, payment);
      if ((!untouchedClaim && !explicitNoStart) || dispatch.refundId || dispatch.providerStatus) {
        return { status: "unavailable" as const };
      }
      const token = randomBytes(32).toString("hex");
      const updated: z.infer<typeof dispatchSchema> = {
        ...dispatch,
        status: "claimed",
        tokenHash: hash(token),
        updatedAt: Date.now(),
      };
      delete updated.flutterwave;
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: updated, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return { status: "recovered" as const, token };
    });
  } catch {
    return { status: "unavailable" as const };
  }
}

/** Worker entry point for one previously authorized Flutterwave refund reservation. */
export async function processFlutterwaveMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  adapter: FlutterwaveMarketplaceRefundAdapter;
}) {
  const identity = identitySchema.safeParse({ orderId: value.orderId, requestId: value.requestId });
  const scope = scopeSchema.safeParse(value.adapter.scope);
  if (!identity.success || !scope.success) {
    return { status: "ineligible" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    await withReservation(identity.data, async (_entry, _row, attempt, order) => {
      flutterwaveRefundPayment(attempt, order, scope.data);
    });
    const claim = await claimMarketplaceRefundDispatch(identity.data);
    if (claim.status === "no_provider_required") {
      return claim;
    }
    if (claim.status === "claimed") {
      return await dispatchClaimedFlutterwaveMarketplaceRefund({
        ...identity.data,
        token: claim.token,
        adapter: value.adapter,
      });
    }
    const recovered = await recoverFlutterwaveMarketplaceRefundClaim({
      ...identity.data,
      scope: scope.data,
    });
    if (recovered.status === "recovered") {
      return await dispatchClaimedFlutterwaveMarketplaceRefund({
        ...identity.data,
        token: recovered.token,
        adapter: value.adapter,
      });
    }
    const result = await reconcileFlutterwaveMarketplaceRefund({
      ...identity.data,
      adapter: value.adapter,
    });
    return result.status === "observed" ? result : { status: "needs_reconciliation" as const };
  } catch {
    return { status: "ineligible" as const };
  }
}

/** Trusted worker only; commits an immutable submission boundary before calling Stripe. */
export async function dispatchClaimedStripeMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
  token: string;
  secretKey: string;
}) {
  const input = { ...value, scope: { ...value.scope } };
  const identity = identitySchema.safeParse({ orderId: input.orderId, requestId: input.requestId });
  const scope = scopeSchema.safeParse(input.scope);
  if (!identity.success || !scope.success || !/^[a-f0-9]{64}$/.test(input.token)) {
    return { status: "ineligible" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  let payment: ReturnType<typeof refundPayment>;
  try {
    const found = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (!tokenMatches(dispatch, input.token)) {
        return null;
      }
      if (dispatch.status !== "claimed") {
        return { status: "needs_reconciliation" as const };
      }
      const payment = refundPayment(attempt, order, scope.data);
      if (dispatch.currency !== payment.currency || dispatch.amount > payment.paymentAmount) {
        return null;
      }
      return { status: "ready" as const, payment };
    });
    if (!found) {
      return { status: "ineligible" as const };
    }
    if (found.status !== "ready") {
      return found;
    }
    payment = found.payment;
  } catch {
    return { status: "ineligible" as const };
  }
  const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
  if (mode !== scope.data.environment) {
    return { status: "not_started" as const };
  }
  let sourceChargeId: string;
  try {
    const stripe = new Stripe(input.secretKey, {
      httpClient: Stripe.createFetchHttpClient(),
      maxNetworkRetries: 0,
      timeout: 10_000,
    });
    const account = await stripe.accounts.retrieveCurrent();
    const intent = await stripe.paymentIntents.retrieve(payment.paymentIntentId);
    if (
      account.object !== "account" ||
      account.id !== scope.data.account ||
      intent.object !== "payment_intent" ||
      intent.id !== payment.paymentIntentId ||
      intent.livemode !== (scope.data.environment === "live") ||
      intent.status !== "succeeded" ||
      intent.amount_received !== payment.paymentAmount ||
      intent.currency !== payment.currency.toLowerCase() ||
      intent.transfer_group !== payment.transferGroup ||
      typeof intent.latest_charge !== "string" ||
      !/^ch_[a-zA-Z0-9]+$/.test(intent.latest_charge)
    ) {
      return { status: "not_started" as const };
    }
    sourceChargeId = intent.latest_charge;
  } catch {
    return { status: "not_started" as const };
  }
  let request: { amount: number; requestKey: string };
  try {
    const claimed = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      const currentPayment = refundPayment(attempt, order, scope.data);
      if (
        dispatch.status !== "claimed" ||
        !tokenMatches(dispatch, input.token) ||
        JSON.stringify(currentPayment) !== JSON.stringify(payment)
      ) {
        return null;
      }
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        {
          dispatch: {
            ...dispatch,
            scope: scope.data,
            paymentIntentId: payment.paymentIntentId,
            paymentAmount: payment.paymentAmount,
            sourceChargeId,
            routingDigest: payment.routingDigest,
            status: "dispatching",
            updatedAt: Date.now(),
          },
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return { amount: dispatch.amount, requestKey: dispatch.requestKey };
    });
    if (!claimed) {
      return { status: "needs_reconciliation" as const };
    }
    request = claimed;
  } catch {
    return { status: "needs_reconciliation" as const };
  }
  const result = await submitStripeRefundOnce({
    scope: scope.data,
    secretKey: input.secretKey,
    chargeId: sourceChargeId,
    paymentIntentId: payment.paymentIntentId,
    paymentAmount: payment.paymentAmount,
    amount: request.amount,
    currency: payment.currency,
    requestKey: request.requestKey,
  });
  try {
    const saved = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        dispatch.status !== "dispatching" ||
        !tokenMatches(dispatch, input.token) ||
        dispatch.sourceChargeId !== sourceChargeId ||
        !samePayment(dispatch, refundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const updated: z.infer<typeof dispatchSchema> = {
        ...dispatch,
        status: result.status,
        updatedAt: Date.now(),
      };
      if (result.status === "observed") {
        updated.refundId = result.refundId;
        updated.providerStatus = result.providerStatus;
        await updateOrderRefundSummary(tx, order, updated);
      }
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: updated, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    if (!saved) {
      return { status: "unknown" as const };
    }
  } catch {
    return { status: "unknown" as const };
  }
  return result;
}

/** Read-only provider reconciliation; an absent refund does not permit resubmission. */
export async function reconcileStripeMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
  secretKey: string;
}) {
  const input = { ...value, scope: { ...value.scope } };
  const identity = identitySchema.safeParse({ orderId: input.orderId, requestId: input.requestId });
  const scope = scopeSchema.safeParse(input.scope);
  if (!identity.success || !scope.success) {
    return { status: "unresolved" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  let saved: z.infer<typeof dispatchSchema>;
  try {
    const found = await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return null;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        !["dispatching", "unknown", "observed"].includes(dispatch.status) ||
        !dispatch.sourceChargeId ||
        !samePayment(dispatch, refundPayment(attempt, order, scope.data))
      ) {
        return null;
      }
      return dispatch;
    });
    if (!found || !found.sourceChargeId || !found.paymentIntentId || !found.paymentAmount) {
      return { status: "unresolved" as const };
    }
    saved = found;
  } catch {
    return { status: "unresolved" as const };
  }
  const observed = await inspectStripeRefund({
    scope: scope.data,
    secretKey: input.secretKey,
    chargeId: saved.sourceChargeId!,
    paymentIntentId: saved.paymentIntentId!,
    paymentAmount: saved.paymentAmount!,
    amount: saved.amount,
    currency: saved.currency,
    requestKey: saved.requestKey,
  });
  if (observed.status !== "observed" || (saved.refundId && saved.refundId !== observed.refundId)) {
    return { status: "unresolved" as const };
  }
  try {
    const updated = await withReservation(identity.data, async (entry, row, attempt, order, tx) => {
      if (!row) {
        return false;
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      if (
        JSON.stringify(dispatch) !== JSON.stringify(saved) ||
        !samePayment(dispatch, refundPayment(attempt, order, scope.data))
      ) {
        return false;
      }
      const next = {
        ...dispatch,
        status: "observed" as const,
        refundId: observed.refundId,
        providerStatus: observed.providerStatus,
        updatedAt: Date.now(),
      };
      await updateOrderRefundSummary(tx, order, next);
      if (
        dispatch.status === "observed" &&
        dispatch.refundId === observed.refundId &&
        dispatch.providerStatus === observed.providerStatus
      ) {
        return true;
      }
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        {
          dispatch: next,
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    return updated ? observed : { status: "unresolved" as const };
  } catch {
    return { status: "unresolved" as const };
  }
}

/** Rotate a pre-submission claim, or one whose provider preflight proved nothing was sent. */
export async function recoverStripeMarketplaceRefundClaim(value: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
}) {
  const input = { ...value, scope: { ...value.scope } };
  const identity = identitySchema.safeParse({ orderId: input.orderId, requestId: input.requestId });
  const scope = scopeSchema.safeParse(input.scope);
  if (!identity.success || !scope.success) {
    return { status: "unavailable" as const };
  }
  identity.data.requestId = identity.data.requestId.toLowerCase();
  try {
    return await withReservation(identity.data, async (entry, row, attempt, order) => {
      if (!row) {
        return { status: "unavailable" as const };
      }
      const dispatch = parseDispatch(row, entry, identity.data.orderId, identity.data.requestId);
      const payment = refundPayment(attempt, order, scope.data);
      if (
        dispatch.refundId ||
        dispatch.providerStatus ||
        (dispatch.status !== "claimed" && dispatch.status !== "not_started") ||
        (dispatch.status === "claimed" &&
          (dispatch.scope ||
            dispatch.sourceChargeId ||
            dispatch.paymentIntentId ||
            dispatch.paymentAmount ||
            dispatch.routingDigest)) ||
        (dispatch.status === "not_started" &&
          (!dispatch.sourceChargeId || !samePayment(dispatch, payment)))
      ) {
        return { status: "unavailable" as const };
      }
      const token = randomBytes(32).toString("hex");
      const updated: z.infer<typeof dispatchSchema> = {
        ...dispatch,
        status: "claimed",
        tokenHash: hash(token),
        updatedAt: Date.now(),
      };
      delete updated.scope;
      delete updated.paymentIntentId;
      delete updated.paymentAmount;
      delete updated.sourceChargeId;
      delete updated.routingDigest;
      await commitDocument(
        marketplaceRefundDispatchCollection.name,
        row.id,
        { dispatch: updated, published: false },
        {
          ctx: context,
          actor: "tancommerce-refund-dispatch",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return { status: "recovered" as const, token };
    });
  } catch {
    return { status: "unavailable" as const };
  }
}

/** Trusted host scheduler entry point; the refund reservation must already be authorized. */
export async function processStripeMarketplaceRefund(value: {
  orderId: string;
  requestId: string;
  scope: PaymentProviderScope;
}) {
  const input = { ...value, scope: { ...value.scope } };
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (
    !secretKey ||
    !scopeSchema.safeParse(input.scope).success ||
    !identitySchema.safeParse({ orderId: input.orderId, requestId: input.requestId }).success
  ) {
    return { status: "ineligible" as const };
  }
  try {
    const identity = identitySchema.parse({ orderId: input.orderId, requestId: input.requestId });
    identity.requestId = identity.requestId.toLowerCase();
    await withReservation(identity, async (_entry, _row, attempt, order) => {
      refundPayment(attempt, order, input.scope);
    });
    const claim = await claimMarketplaceRefundDispatch({
      orderId: input.orderId,
      requestId: input.requestId,
    });
    if (claim.status === "no_provider_required") {
      return claim;
    }
    if (claim.status === "claimed") {
      return await dispatchClaimedStripeMarketplaceRefund({
        ...input,
        token: claim.token,
        secretKey,
      });
    }
    const recovered = await recoverStripeMarketplaceRefundClaim(input);
    if (recovered.status === "recovered") {
      return await dispatchClaimedStripeMarketplaceRefund({
        ...input,
        token: recovered.token,
        secretKey,
      });
    }
    const observed = await reconcileStripeMarketplaceRefund({ ...input, secretKey });
    return observed.status === "observed" ? observed : { status: "needs_reconciliation" as const };
  } catch {
    return { status: "ineligible" as const };
  }
}

/** Bounded, resumable discovery of authorized refund reservations for a trusted scheduler. */
export async function recoverStripeMarketplaceRefunds(value: {
  scope: PaymentProviderScope;
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
}) {
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error("Stripe refund recovery is not configured.");
  }
  return recoverMarketplaceRefunds({
    ...value,
    providerId: "stripe",
    process: processStripeMarketplaceRefund,
  });
}

/** Page Paystack reservations within the configured account from a trusted scheduler. */
export async function recoverPaystackMarketplaceRefunds(value: {
  adapter: PaystackMarketplaceRefundAdapter;
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
}) {
  return recoverMarketplaceRefunds({
    scope: value.adapter.scope,
    cursor: value.cursor,
    limit: value.limit,
    providerId: "paystack",
    process: ({ orderId, requestId }) =>
      processPaystackMarketplaceRefund({ orderId, requestId, adapter: value.adapter }),
  });
}

/** Page Flutterwave reservations within the configured account from a trusted scheduler. */
export async function recoverFlutterwaveMarketplaceRefunds(value: {
  adapter: FlutterwaveMarketplaceRefundAdapter;
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
}) {
  return recoverMarketplaceRefunds({
    scope: value.adapter.scope,
    cursor: value.cursor,
    limit: value.limit,
    providerId: "flutterwave",
    process: ({ orderId, requestId }) =>
      processFlutterwaveMarketplaceRefund({ orderId, requestId, adapter: value.adapter }),
  });
}

/** Page pending notices for a trusted account-bound host scheduler. */
export async function recoverMarketplaceRefundNotices(value: {
  scope: PaymentProviderScope;
  providerId: "stripe" | "paystack" | "flutterwave";
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
  authorize: Parameters<typeof processMarketplaceRefundNotice>[0]["authorize"];
  notify: Parameters<typeof processMarketplaceRefundNotice>[0]["notify"];
  leaseMs?: number;
  retryAfterMs?: number;
}) {
  const page = await recoverMarketplaceRefunds({
    scope: value.scope,
    providerId: value.providerId,
    cursor: value.cursor,
    limit: value.limit,
    process: ({ orderId, requestId }) =>
      processMarketplaceRefundNotice({
        orderId,
        requestId,
        authorize: value.authorize,
        notify: value.notify,
        leaseMs: value.leaseMs,
        retryAfterMs: value.retryAfterMs,
      }),
  });
  return { ...page, items: page.items.filter((item) => item.status !== "unavailable") };
}

async function recoverMarketplaceRefunds<T extends { status: string }>(value: {
  scope: PaymentProviderScope;
  cursor?: { ledgerId: string; offset: number };
  limit?: number;
  providerId: "stripe" | "paystack" | "flutterwave";
  process: (input: {
    orderId: string;
    requestId: string;
    scope: PaymentProviderScope;
  }) => Promise<T>;
}) {
  const scope = scopeSchema.parse({ ...value.scope });
  const cursor =
    value.cursor === undefined
      ? undefined
      : z
          .strictObject({
            ledgerId: z.string().regex(/^refund-ledger-[a-f0-9]{64}$/),
            offset: z.int().min(0).max(1000),
          })
          .parse(value.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(value.limit ?? 25);
  const storage = await getCheckoutStorage();
  const items: Array<{ orderId: string; requestId: string } & T> = [];
  let ledgerCursor: string | undefined = cursor?.ledgerId;
  let offset = cursor?.offset ?? 0;
  let resume = Boolean(cursor);
  let scanned = 0;
  let lastProcessedCount = 0;
  while (scanned < 100) {
    let row: Row;
    if (resume && ledgerCursor) {
      row = await storage.getDocument(marketplaceRefundLedgerCollection.name, ledgerCursor);
      resume = false;
      if (!row || row.deletedAt) {
        throw new Error("Refund recovery cursor is unavailable.");
      }
    } else {
      const where: Array<
        NonNullable<Parameters<StorageOps["queryDocuments"]>[0]["where"]>[number]
      > = [];
      if (ledgerCursor) {
        where.push({ field: "id", op: "gt", value: ledgerCursor });
      }
      const page = await storage.queryDocuments({
        collections: [marketplaceRefundLedgerCollection.name],
        where,
        sort: { field: "id", dir: "asc" },
        limit: 1,
      });
      row = page.items[0] ?? null;
      offset = 0;
      if (!row) {
        return { items, nextCursor: null };
      }
    }
    scanned++;
    const ledger = marketplaceRefundLedgerSchema.safeParse(row.doc.ledger);
    if (
      row.deletedAt ||
      !ledger.success ||
      row.doc.orderId !== ledger.data.orderId ||
      row.id !== ledgerId(ledger.data.orderId) ||
      offset > ledger.data.entries.length
    ) {
      throw new Error("Refund recovery ledger is inconsistent.");
    }
    lastProcessedCount = ledger.data.entries.length;
    const order = await storage.getDocument(orderCollection.name, ledger.data.orderId);
    const checkoutId = z.string().min(1).safeParse(order?.doc.checkoutAttemptId);
    if (!order || order.deletedAt || !checkoutId.success) {
      throw new Error("Refund recovery order is unavailable.");
    }
    const attempt = await storage.getDocument(checkoutAttemptCollection.name, checkoutId.data);
    if (!attempt || attempt.deletedAt || attempt.doc.marketplaceEnabled !== true) {
      throw new Error("Refund recovery payment is unavailable.");
    }
    const provider = z.object({ provider: z.string() }).safeParse(attempt.doc.providerIdentity);
    if (!provider.success) {
      throw new Error("Refund recovery provider is unavailable.");
    }
    if (provider.data.provider === value.providerId) {
      const routing = z.object({ scope: scopeSchema }).safeParse(attempt.doc.marketplaceRouting);
      if (!routing.success) {
        throw new Error("Refund recovery scope is unavailable.");
      }
      if (JSON.stringify(routing.data.scope) === JSON.stringify(scope)) {
        while (offset < ledger.data.entries.length && items.length < limit) {
          const entry = ledger.data.entries[offset];
          if (!entry) {
            throw new Error("Refund recovery ledger is inconsistent.");
          }
          const result = await value.process({
            orderId: ledger.data.orderId,
            requestId: entry.requestId,
            scope,
          });
          items.push({ orderId: ledger.data.orderId, requestId: entry.requestId, ...result });
          offset++;
        }
        if (items.length === limit) {
          return { items, nextCursor: { ledgerId: row.id, offset } };
        }
      }
    }
    ledgerCursor = row.id;
  }
  return {
    items,
    nextCursor: ledgerCursor ? { ledgerId: ledgerCursor, offset: lastProcessedCount } : null,
  };
}

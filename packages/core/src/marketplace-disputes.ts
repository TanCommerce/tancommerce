import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  marketplaceDisputeCollection,
  orderCollection,
} from "./collections/index.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { paystackRefundPayment } from "./marketplace-refund-dispatch.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { paystackDisputeTypes } from "./paystack-dispute-evidence.ts";
import { providerCheckoutIdentityKey } from "./provider-checkout-start.ts";
import {
  checkProviderEventClaim,
  claimProviderEvent,
  finishProviderEvent,
} from "./provider-event-work.ts";
import { validatePaymentProviderScope } from "./payment-provider/registry.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";

const context = systemContext("record a verified marketplace dispute observation");
const statusSchema = z.enum([
  "awaiting-merchant-feedback",
  "awaiting-bank-feedback",
  "pending",
  "resolved",
]);
const observationSchema = z.strictObject({
  orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
  marketplaceId: z.string().min(1).max(256),
  provider: z.literal("paystack"),
  account: z.string().regex(/^[1-9][0-9]*$/),
  environment: z.enum(["test", "live"]),
  disputeId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  providerStatus: statusSchema,
  providerUpdatedAt: z.iso.datetime({ precision: 3 }),
  observedAt: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  paymentAmount: z.int().positive(),
  disputedAmount: z.literal("unknown"),
  sellerAllocations: z.array(
    z.strictObject({ sellerId: z.string().min(1).max(256), amount: z.int().nonnegative() }),
  ),
  sellerRecovery: z.literal("not_observed"),
  alert: z.strictObject({
    createdAt: z.int().positive(),
    acknowledgedAt: z.int().positive().optional(),
    initial: z.strictObject({
      attempts: z.int().nonnegative(),
      state: z.enum(["pending", "sending", "retry", "sent"]),
      nextAttemptAt: z.int().nonnegative(),
      leaseHash: z.hash("sha256").optional(),
      leaseUntil: z.int().positive().optional(),
      sentAt: z.int().positive().optional(),
    }),
    escalation: z.strictObject({
      attempts: z.int().nonnegative(),
      state: z.enum(["pending", "sending", "retry", "sent"]),
      nextAttemptAt: z.int().nonnegative(),
      leaseHash: z.hash("sha256").optional(),
      leaseUntil: z.int().positive().optional(),
      sentAt: z.int().positive().optional(),
    }),
  }),
});
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function observationId(
  scope: PaymentProviderScope,
  disputeId: string,
  updatedAt: string,
  status: string,
) {
  return `dispute-${hash(JSON.stringify(["paystack", scope.marketplace, scope.account, scope.environment, disputeId, updatedAt, status]))}`;
}
export type PaystackDisputeReader = {
  scope: PaymentProviderScope;
  inspect: (input: {
    disputeId: string;
    transactionId: string;
    reference: string;
    amount: { amount: number; currency: string };
  }) => Promise<
    | { status: "unresolved" }
    | {
        status: "observed";
        disputeId: string;
        providerStatus: z.infer<typeof statusSchema>;
        updatedAt: string;
      }
  >;
};

/** Scheduler entry; provider readback runs outside storage transactions. */
export async function processPaystackMarketplaceDisputeEvent(input: {
  eventId: string;
  reader: PaystackDisputeReader;
  retryAfterMs?: number;
  leaseMs?: number;
}) {
  const scope = validatePaymentProviderScope(input.reader.scope);
  const retryAfterMs = z
    .int()
    .min(0)
    .max(86_400_000)
    .parse(input.retryAfterMs ?? 30_000);
  const identity = { eventId: input.eventId, providerId: "paystack", scope };
  const claim = await claimProviderEvent({ ...identity, leaseMs: input.leaseMs });
  if (claim.status !== "claimed") {
    return claim.status;
  }
  const finish = async (outcome: "processed" | "retry" | "needs_review") => {
    const done = await finishProviderEvent({
      ...identity,
      token: claim.token,
      outcome,
      ...(outcome === "retry" && { retryAfterMs }),
    });
    return done ? outcome : ("lease_lost" as const);
  };
  const event = claim.event;
  const evidence = event.paystackDisputeEvidence;
  if (
    !evidence ||
    !event.reference ||
    !paystackDisputeTypes.some((type) => type === event.eventType)
  ) {
    return finish("needs_review");
  }
  const storage = await getCheckoutStorage();
  const referenceKey = providerCheckoutIdentityKey(
    "paystack",
    scope,
    evidence.reference,
    "reference",
  );
  const matches = await storage.queryDocuments({
    collections: [checkoutAttemptCollection.name],
    includeDeleted: true,
    where: [{ field: "providerReferenceKey", value: referenceKey, scalar: true }],
    limit: 2,
  });
  if (matches.items.length > 1 || matches.items[0]?.deletedAt) {
    return finish("needs_review");
  }
  const attempt = matches.items[0];
  if (!attempt) {
    return finish("retry");
  }
  const order = await storage.getDocument(orderCollection.name, attempt.id);
  if (
    !order ||
    order.deletedAt ||
    !hasCapturedOrderPayment(order.doc.paymentStatus) ||
    attempt.doc.paymentStatus !== "paid"
  ) {
    return finish("retry");
  }
  let payment: ReturnType<typeof paystackRefundPayment>;
  try {
    payment = paystackRefundPayment(attempt, order, scope);
  } catch {
    return finish("needs_review");
  }
  if (
    payment.paymentId !== evidence.transactionId ||
    payment.transactionReference !== evidence.reference
  ) {
    return finish("needs_review");
  }
  let observed: unknown;
  try {
    observed = await input.reader.inspect({
      disputeId: evidence.disputeId,
      transactionId: payment.paymentId,
      reference: payment.transactionReference,
      amount: { amount: payment.paymentAmount, currency: payment.currency },
    });
  } catch {
    return finish("retry");
  }
  const parsed = z
    .strictObject({
      status: z.literal("observed"),
      disputeId: z.string(),
      providerStatus: statusSchema,
      updatedAt: z.iso.datetime({ precision: 3 }),
    })
    .safeParse(observed);
  if (!parsed.success || parsed.data.disputeId !== evidence.disputeId) {
    return finish("retry");
  }
  const currentClaim = {
    ...identity,
    token: claim.token,
    deliveryId: event.deliveryId,
    eventType: event.eventType,
    reference: event.reference,
    bodyDigest: event.bodyDigest,
    paystackSplitEvidence: event.paystackSplitEvidence,
    paystackDisputeEvidence: evidence,
  };
  const saved = await storage.transaction(async (tx) => {
    const currentAttempt = await tx.getDocument(checkoutAttemptCollection.name, attempt.id);
    const currentOrder = await tx.getDocument(orderCollection.name, attempt.id);
    if (
      !currentAttempt ||
      currentAttempt.deletedAt ||
      currentAttempt.doc.paymentStatus !== "paid" ||
      !currentOrder ||
      currentOrder.deletedAt ||
      !hasCapturedOrderPayment(currentOrder.doc.paymentStatus) ||
      !(await checkProviderEventClaim(tx, currentClaim))
    ) {
      return false;
    }
    let allocation: ReturnType<typeof validateMarketplaceAllocationSnapshot>;
    try {
      if (
        JSON.stringify(paystackRefundPayment(currentAttempt, currentOrder, scope)) !==
        JSON.stringify(payment)
      ) {
        return false;
      }
      allocation = validateMarketplaceAllocationSnapshot(currentAttempt.doc.marketplaceAllocation);
      if (
        allocation.marketplaceId !== scope.marketplace ||
        allocation.payableAmount !== payment.paymentAmount ||
        allocation.currency !== payment.currency
      ) {
        return false;
      }
    } catch {
      return false;
    }
    const id = observationId(
      scope,
      evidence.disputeId,
      parsed.data.updatedAt,
      parsed.data.providerStatus,
    );
    const previous = await tx.getDocument(marketplaceDisputeCollection.name, id);
    const data = observationSchema.parse({
      orderId: attempt.id,
      marketplaceId: scope.marketplace,
      provider: "paystack",
      account: scope.account,
      environment: scope.environment,
      disputeId: evidence.disputeId,
      providerStatus: parsed.data.providerStatus,
      providerUpdatedAt: parsed.data.updatedAt,
      observedAt: Date.now(),
      currency: payment.currency,
      paymentAmount: payment.paymentAmount,
      disputedAmount: "unknown",
      sellerAllocations: allocation.sellers,
      sellerRecovery: "not_observed",
      alert: {
        createdAt: Date.now(),
        initial: { attempts: 0, state: "pending", nextAttemptAt: Date.now() },
        escalation: { attempts: 0, state: "pending", nextAttemptAt: Date.now() },
      },
    });
    if (previous) {
      const old = observationSchema.safeParse(previous.doc.observation);
      const immutableEvidence = (value: z.infer<typeof observationSchema>) => ({
        orderId: value.orderId,
        marketplaceId: value.marketplaceId,
        provider: value.provider,
        account: value.account,
        environment: value.environment,
        disputeId: value.disputeId,
        providerStatus: value.providerStatus,
        providerUpdatedAt: value.providerUpdatedAt,
        currency: value.currency,
        paymentAmount: value.paymentAmount,
        disputedAmount: value.disputedAmount,
        sellerAllocations: value.sellerAllocations,
        sellerRecovery: value.sellerRecovery,
      });
      if (
        previous.deletedAt ||
        previous.doc.orderId !== attempt.id ||
        !old.success ||
        JSON.stringify(immutableEvidence(old.data)) !== JSON.stringify(immutableEvidence(data))
      ) {
        throw new Error("Dispute observation conflicts with stored evidence");
      }
      return id;
    }
    await commitDocument(
      marketplaceDisputeCollection.name,
      id,
      { orderId: attempt.id, observation: data, published: false },
      {
        ctx: context,
        actor: "tancommerce-dispute",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    await appendMarketplaceAudit(
      tx,
      {
        marketplaceId: scope.marketplace,
        actor: "tancommerce-dispute",
        action: "marketplace.dispute.observed",
        outcome: "success",
        targetType: "dispute",
        targetId: id,
        at: data.observedAt,
      },
      `dispute-observed:${id}`,
    );
    return id;
  });
  const outcome = await finish(saved ? "processed" : "retry");
  return outcome === "processed" && saved
    ? { status: outcome, disputeObservationId: saved }
    : outcome;
}

/** The host must lock staff permission for the whole order in the supplied transaction. */
export async function readMarketplaceDispute(value: {
  disputeObservationId: string;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
}) {
  const id = z
    .string()
    .regex(/^dispute-[a-f0-9]{64}$/)
    .parse(value.disputeObservationId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const row = await transaction.getDocument(marketplaceDisputeCollection.name, id);
    const parsed = observationSchema.safeParse(row?.doc.observation);
    if (!row || row.deletedAt || !parsed.success || row.doc.orderId !== parsed.data.orderId) {
      throw new CmsError("Dispute observation not found.", "NOT_FOUND");
    }
    const data = parsed.data;
    if (
      id !==
      observationId(
        { marketplace: data.marketplaceId, account: data.account, environment: data.environment },
        data.disputeId,
        data.providerUpdatedAt,
        data.providerStatus,
      )
    ) {
      throw new CmsError("Dispute observation is inconsistent.", "CONFLICT");
    }
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction,
          orderId: data.orderId,
          marketplaceId: data.marketplaceId,
        })) === true;
    } catch {
      throw new CmsError("Dispute authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Dispute observation not found.", "NOT_FOUND");
    }
    return { disputeObservationId: id, ...data };
  });
}

/** List observations only after whole-order authorization in the same transaction. */
export async function listMarketplaceDisputes(value: {
  orderId: string;
  cursor?: string;
  limit?: number;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
}) {
  const orderId = z
    .string()
    .regex(/^checkout-[a-f0-9]{64}$/)
    .parse(value.orderId);
  const cursor =
    value.cursor === undefined
      ? undefined
      : z
          .string()
          .regex(/^dispute-[a-f0-9]{64}$/)
          .parse(value.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(value.limit ?? 25);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    const order = await transaction.getDocument(orderCollection.name, orderId);
    const scope = z
      .object({ marketplaceId: z.string().min(1) })
      .safeParse(attempt?.doc.marketplaceAllocation);
    if (
      !attempt ||
      attempt.deletedAt ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== orderId ||
      !scope.success
    ) {
      throw new CmsError("Dispute order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction,
          orderId,
          marketplaceId: scope.data.marketplaceId,
        })) === true;
    } catch {
      throw new CmsError("Dispute authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Dispute order not found.", "NOT_FOUND");
    }
    const page = await transaction.queryDocuments({
      collections: [marketplaceDisputeCollection.name],
      where: [
        { field: "orderId", value: orderId, scalar: true },
        ...(cursor ? [{ field: "id", op: "gt" as const, value: cursor }] : []),
      ],
      sort: { field: "id", dir: "asc" },
      limit: limit + 1,
    });
    const rows = page.items.slice(0, limit);
    const items = rows.map((row) => {
      const parsed = observationSchema.safeParse(row.doc.observation);
      if (
        row.deletedAt ||
        !parsed.success ||
        row.doc.orderId !== orderId ||
        parsed.data.orderId !== orderId ||
        parsed.data.marketplaceId !== scope.data.marketplaceId ||
        row.id !==
          observationId(
            {
              marketplace: parsed.data.marketplaceId,
              account: parsed.data.account,
              environment: parsed.data.environment,
            },
            parsed.data.disputeId,
            parsed.data.providerUpdatedAt,
            parsed.data.providerStatus,
          )
      ) {
        throw new CmsError("Dispute observation is inconsistent.", "CONFLICT");
      }
      return { disputeObservationId: row.id, ...parsed.data };
    });
    return { items, nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null };
  });
}

/** Deliver deduplicated dispute alerts through a host channel after the 15-minute default. */
export async function recoverMarketplaceDisputeAlerts(value: {
  cursor?: string;
  limit?: number;
  alertAfterMs?: number;
  escalateAfterMs?: number;
  leaseMs?: number;
  retryAfterMs?: number;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
  notify?: (input: {
    idempotencyKey: string;
    orderId: string;
    marketplaceId: string;
    provider: "paystack";
    disputeId: string;
    status: z.infer<typeof statusSchema>;
    stage: "initial" | "escalation";
    currency: string;
    paymentAmount: number;
    sellerAllocations: Array<{ sellerId: string; amount: number }>;
  }) => Promise<void>;
}) {
  const cursor =
    value.cursor === undefined
      ? undefined
      : z
          .string()
          .regex(/^dispute-[a-f0-9]{64}$/)
          .parse(value.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(value.limit ?? 25);
  const alertAfterMs = z
    .int()
    .min(0)
    .max(604_800_000)
    .parse(value.alertAfterMs ?? 900_000);
  const escalateAfterMs = z
    .int()
    .min(alertAfterMs)
    .max(2_592_000_000)
    .parse(value.escalateAfterMs ?? 86_400_000);
  const retryAfterMs = z
    .int()
    .min(1000)
    .max(86_400_000)
    .parse(value.retryAfterMs ?? 30_000);
  const leaseMs = z
    .int()
    .min(1000)
    .max(3_600_000)
    .parse(value.leaseMs ?? 60_000);
  if (!value.notify) {
    return {
      items: [] as Array<{ disputeObservationId: string; status: string }>,
      nextCursor: cursor ?? null,
      warning: "notification_channel_unavailable" as const,
    };
  }
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [marketplaceDisputeCollection.name],
    ...(cursor && { where: [{ field: "id", op: "gt" as const, value: cursor }] }),
    sort: { field: "id", dir: "asc" },
    limit: limit + 1,
  });
  const rows = page.items.slice(0, limit);
  const items: Array<{ disputeObservationId: string; status: string }> = [];
  for (const row of rows) {
    const token = randomBytes(32).toString("hex");
    const claim = await storage.transaction(async (tx) => {
      const current = await tx.getDocument(marketplaceDisputeCollection.name, row.id);
      const parsed = observationSchema.safeParse(current?.doc.observation);
      if (
        !current ||
        current.deletedAt ||
        !parsed.success ||
        current.doc.orderId !== parsed.data.orderId
      ) {
        return null;
      }
      const data = parsed.data;
      let allowed: boolean;
      try {
        allowed =
          (await value.authorize({
            transaction: tx,
            orderId: data.orderId,
            marketplaceId: data.marketplaceId,
          })) === true;
      } catch {
        return null;
      }
      if (!allowed || data.alert.acknowledgedAt) {
        return null;
      }
      const now = Date.now();
      const stage =
        now >= data.alert.createdAt + escalateAfterMs && data.alert.escalation.state !== "sent"
          ? "escalation"
          : data.alert.escalation.state === "sent"
            ? null
            : now >= data.alert.createdAt + alertAfterMs && data.alert.initial.state !== "sent"
              ? "initial"
              : null;
      if (!stage) {
        return null;
      }
      const previous = data.alert[stage];
      if (
        (previous.state === "sending" && (previous.leaseUntil ?? 0) > now) ||
        previous.nextAttemptAt > now
      ) {
        return null;
      }
      const nextAlert = {
        ...data.alert,
        [stage]: {
          attempts: previous.attempts + 1,
          state: "sending" as const,
          nextAttemptAt: now,
          leaseHash: hash(token),
          leaseUntil: now + leaseMs,
        },
      };
      await commitDocument(
        marketplaceDisputeCollection.name,
        row.id,
        { ...current.doc, observation: { ...data, alert: nextAlert } },
        {
          ctx: context,
          actor: "tancommerce-dispute-alert",
          expectedRevision: z.int().positive().parse(current.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return { stage, data };
    });
    if (!claim) {
      continue;
    }
    const stage = z.enum(["initial", "escalation"]).parse(claim.stage);
    const key = `dispute-alert-${hash(JSON.stringify([row.id, stage]))}`;
    let sent = false;
    try {
      await value.notify({
        idempotencyKey: key,
        orderId: claim.data.orderId,
        marketplaceId: claim.data.marketplaceId,
        provider: "paystack",
        disputeId: claim.data.disputeId,
        status: claim.data.providerStatus,
        stage,
        currency: claim.data.currency,
        paymentAmount: claim.data.paymentAmount,
        sellerAllocations: claim.data.sellerAllocations,
      });
      sent = true;
    } catch {
      /* Retry with the same idempotency key. */
    }
    const saved = await storage.transaction(async (tx) => {
      const current = await tx.getDocument(marketplaceDisputeCollection.name, row.id);
      const parsed = observationSchema.safeParse(current?.doc.observation);
      const delivery = parsed.success ? parsed.data.alert[stage] : undefined;
      if (
        !current ||
        current.deletedAt ||
        !parsed.success ||
        !delivery?.leaseHash ||
        delivery.state !== "sending" ||
        !timingSafeEqual(Buffer.from(delivery.leaseHash, "hex"), Buffer.from(hash(token), "hex"))
      ) {
        return false;
      }
      const now = Date.now();
      const nextAlert = {
        ...parsed.data.alert,
        [stage]: {
          attempts: delivery.attempts,
          state: sent ? ("sent" as const) : ("retry" as const),
          nextAttemptAt: sent
            ? stage === "initial"
              ? Number.MAX_SAFE_INTEGER
              : now + 86_400_000
            : now + retryAfterMs,
          ...(sent && { sentAt: now }),
        },
      };
      await commitDocument(
        marketplaceDisputeCollection.name,
        row.id,
        { ...current.doc, observation: { ...parsed.data, alert: nextAlert } },
        {
          ctx: context,
          actor: "tancommerce-dispute-alert",
          expectedRevision: z.int().positive().parse(current.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return true;
    });
    items.push({
      disputeObservationId: row.id,
      status: saved ? (sent ? "sent" : "retry") : "lease_lost",
    });
  }
  return { items, nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null };
}

export async function acknowledgeMarketplaceDisputeAlert(value: {
  disputeObservationId: string;
  actor: string;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
}) {
  const id = z
    .string()
    .regex(/^dispute-[a-f0-9]{64}$/)
    .parse(value.disputeObservationId);
  const actor = z
    .string()
    .min(1)
    .max(256)
    .refine((item) => item === item.trim())
    .parse(value.actor);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const row = await tx.getDocument(marketplaceDisputeCollection.name, id);
    const parsed = observationSchema.safeParse(row?.doc.observation);
    if (!row || row.deletedAt || !parsed.success) {
      throw new CmsError("Dispute observation not found.", "NOT_FOUND");
    }
    const data = parsed.data;
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction: tx,
          orderId: data.orderId,
          marketplaceId: data.marketplaceId,
        })) === true;
    } catch {
      throw new CmsError("Dispute authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Dispute observation not found.", "NOT_FOUND");
    }
    if (data.alert.acknowledgedAt) {
      return { acknowledgedAt: data.alert.acknowledgedAt, duplicate: true };
    }
    const acknowledgedAt = Date.now();
    await commitDocument(
      marketplaceDisputeCollection.name,
      id,
      { ...row.doc, observation: { ...data, alert: { ...data.alert, acknowledgedAt } } },
      {
        ctx: context,
        actor,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { acknowledgedAt, duplicate: false };
  });
}

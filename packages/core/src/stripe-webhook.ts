import { readWebhookBody } from "./webhook-body.ts";
import { CmsError, cmsLogger, isCmsError } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { settleStripeCheckout } from "./checkout-settlement.ts";
import type { StripeCheckoutClient } from "./checkout-capture.ts";
import type { StripeWebhookOptions } from "./index.ts";
import { checkoutAttemptCollection, paymentConfirmationCollection } from "./collections/index.ts";
import {
  createStripeCheckoutClient,
  verifyStripeEvent,
} from "./payment-provider/stripe-provider.ts";
import { assertStripeIdentity } from "./payment-provider/stripe-identity.ts";
import { requireRecoveryGuard } from "./recovery-guard.ts";
import type { RecoveryGuard } from "./recovery-guard.ts";
import { putTransactionalDocument } from "./transactional-document.ts";
import {
  assertStripeEventIdentity,
  stripeEventIds,
} from "./payment-provider/stripe-event-identity.ts";

import { observeStripeOrderDispute, stripeOrderDisputeEvent } from "./stripe-order-disputes.ts";

const attempts = checkoutAttemptCollection.name;
const events = paymentConfirmationCollection.name;
const sessionNotice = z.object({
  object: z.literal("checkout.session"),
  id: z.string().regex(/^cs_(?:test|live)_[a-zA-Z0-9]+$/),
  mode: z.literal("payment"),
  metadata: z.object({ checkoutAttemptId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]).optional(),
  payment_intent: z.union([z.string(), z.object({ id: z.string() })]).nullish(),
  amount_total: z.int().nonnegative().nullish(),
  currency: z
    .string()
    .regex(/^[a-z]{3}$/i)
    .nullish(),
});
const checkoutEventType = z.enum([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);
const recordedNotice = z.object({
  stripeEventId: z.string(),
  stripeAccountId: z.string(),
  checkoutAttemptId: z.string(),
  stripeSessionId: z.string(),
  stripePaymentIntentId: z.string().optional(),
  stripePaidEventAt: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.iso.datetime().optional(),
  ),
  amount: z.int().nonnegative().optional(),
  currency: z.string().optional(),
  livemode: z.boolean(),
  outcome: z.enum(["pending", "paid", "failed", "expired"]),
});
const processingState = z.enum([
  "awaiting_attempt",
  "awaiting_session",
  "pending",
  "processed",
  "ignored",
]);

export type StripeCheckoutNotice = z.infer<typeof recordedNotice>;
type Notice = StripeCheckoutNotice;
type ProcessingState = z.infer<typeof processingState>;
type StoredDocument = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];
type VerifiedEvent = NonNullable<Awaited<ReturnType<typeof verifyStripeEvent>>>;

function outcome(
  event: z.infer<typeof checkoutEventType>,
  status: z.infer<typeof sessionNotice>["payment_status"],
): Notice["outcome"] {
  if (
    status === "paid" &&
    (event === "checkout.session.completed" || event === "checkout.session.async_payment_succeeded")
  ) {
    return "paid";
  }
  if (status === "unpaid" && event === "checkout.session.async_payment_failed") {
    return "failed";
  }
  if (status === "unpaid" && event === "checkout.session.expired") {
    return "expired";
  }
  return "pending";
}

function normalize(event: VerifiedEvent) {
  const type = checkoutEventType.safeParse(event.type);
  const session = sessionNotice.safeParse(event.data?.object);
  if (
    !type.success ||
    !session.success ||
    !/^evt_[a-zA-Z0-9]+$/.test(event.id) ||
    typeof event.livemode !== "boolean"
  ) {
    return null;
  }
  const data = session.data;
  const paymentOutcome = outcome(type.data, data.payment_status);
  const eventTime = z
    .int()
    .positive()
    .max(Math.floor(Date.now() / 1000))
    .safeParse(event.created);
  return {
    stripeEventId: event.id,
    checkoutAttemptId: data.metadata.checkoutAttemptId,
    stripeSessionId: data.id,
    stripePaymentIntentId:
      typeof data.payment_intent === "string" ? data.payment_intent : data.payment_intent?.id,
    amount: data.amount_total ?? undefined,
    currency: data.currency?.toUpperCase(),
    livemode: event.livemode,
    outcome: paymentOutcome,
    ...(paymentOutcome === "paid" && eventTime.success
      ? { stripePaidEventAt: new Date(eventTime.data * 1000).toISOString() }
      : null),
  };
}

function classify(attempt: StoredDocument, notice: Notice): ProcessingState {
  assertStripeIdentity(attempt);
  const mode = z.object({ livemode: z.boolean() }).safeParse(attempt.stripeSessionOptions);
  if (
    (attempt.stripeAccountId && attempt.stripeAccountId !== notice.stripeAccountId) ||
    (mode.success && mode.data.livemode !== notice.livemode)
  ) {
    return "ignored";
  }
  if (!attempt.stripeSessionId) {
    return "awaiting_session";
  }
  if (
    !mode.success ||
    attempt.stripeAccountId !== notice.stripeAccountId ||
    attempt.stripeSessionId !== notice.stripeSessionId
  ) {
    return "ignored";
  }
  const { quote } = readReservation(attempt);
  if (
    (notice.amount !== undefined && notice.amount !== quote.payableAmount) ||
    (notice.currency && notice.currency !== quote.currency)
  ) {
    return "ignored";
  }
  return "pending";
}

async function saveState(
  tx: Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0],
  existing: NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>> | null,
  id: string,
  notice: Notice,
  state: ProcessingState,
  revision: number,
) {
  const { amount, currency, stripePaymentIntentId, ...identity } = notice;
  const document = {
    ...identity,
    providerEventIdentity: {
      provider: "stripe",
      account: notice.stripeAccountId,
      environment: notice.livemode ? "live" : "test",
      deliveryId: notice.stripeEventId,
    },
    processingState: state,
    published: false,
  };
  if (amount !== undefined) {
    Object.assign(document, { amount });
  }
  if (currency !== undefined) {
    Object.assign(document, { currency });
  }
  if (stripePaymentIntentId !== undefined) {
    Object.assign(document, { stripePaymentIntentId });
  }
  await putTransactionalDocument({
    tx,
    collection: events,
    id,
    title: notice.stripeEventId,
    existing,
    expectedRevision: revision,
    document,
  });
}

async function recordDelivery(delivery: Notice, stripe: StripeCheckoutClient) {
  const { legacy: legacyId, scoped: scopedId } = stripeEventIds(
    delivery.stripeAccountId,
    delivery.stripeEventId,
    delivery.livemode,
  );
  const storage = await getCheckoutStorage();
  const legacy = await storage.getDocument(events, legacyId);
  let id = scopedId;
  if (legacy) {
    const identity = z
      .object({
        stripeAccountId: z.string(),
        stripeEventId: z.string(),
        livemode: z.boolean(),
      })
      .safeParse(legacy.doc);
    if (
      !identity.success ||
      identity.data.stripeAccountId !== delivery.stripeAccountId ||
      identity.data.stripeEventId !== delivery.stripeEventId
    ) {
      throw new CmsError("The stored Stripe event identity is inconsistent.", "CONFLICT");
    }
    if (identity.data.livemode === delivery.livemode) {
      id = legacyId;
    }
  }
  return processRecordedEvent(id, delivery.checkoutAttemptId, stripe, delivery);
}

async function stageRecordedEvent(
  id: string,
  attemptId: string,
  delivery?: Notice,
  recoveryGuard?: RecoveryGuard,
): Promise<ProcessingState> {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const attempt = await tx.getDocument(attempts, attemptId);
    const previous = await tx.getDocument(events, id);
    if (recoveryGuard) {
      if (
        !attempt ||
        attempt.deletedAt ||
        !previous ||
        previous.deletedAt ||
        previous.doc.checkoutAttemptId !== attemptId
      ) {
        throw new CmsError("Recovery target not found.", "NOT_FOUND");
      }
      await requireRecoveryGuard(recoveryGuard, tx, attemptId);
    }
    if (previous && !previous.deletedAt) {
      assertStripeEventIdentity(previous.doc, id);
      const notice = recordedNotice.parse(previous.doc);
      if (
        delivery &&
        (notice.checkoutAttemptId !== delivery.checkoutAttemptId ||
          notice.stripeSessionId !== delivery.stripeSessionId ||
          notice.stripeAccountId !== delivery.stripeAccountId ||
          notice.stripeEventId !== delivery.stripeEventId ||
          notice.livemode !== delivery.livemode ||
          notice.outcome !== delivery.outcome)
      ) {
        throw new CmsError("The Stripe event conflicts with a previous delivery.", "CONFLICT");
      }
      const state = processingState.parse(previous.doc.processingState);
      if (state === "ignored" || state === "processed") {
        return state;
      }
      if (notice.checkoutAttemptId !== attemptId) {
        return "ignored";
      }
      const nextState =
        attempt && !attempt.deletedAt ? classify(attempt.doc, notice) : "awaiting_attempt";
      if (nextState !== state) {
        await saveState(
          tx,
          previous,
          id,
          notice,
          nextState,
          z.int().positive().parse(previous.doc._revision),
        );
      }
      return nextState;
    }
    if (previous) {
      throw new CmsError("The recorded Stripe event is unavailable.", "CONFLICT");
    }
    if (!delivery) {
      return "ignored";
    }
    const state =
      attempt && !attempt.deletedAt ? classify(attempt.doc, delivery) : "awaiting_attempt";
    await saveState(tx, previous, id, delivery, state, 0);
    return state;
  });
}

async function processRecordedEvent(
  id: string,
  attemptId: string,
  stripe: StripeCheckoutClient,
  delivery?: Notice,
  recoveryGuard?: RecoveryGuard,
): Promise<ProcessingState> {
  const state = await stageRecordedEvent(id, attemptId, delivery, recoveryGuard);
  if (state !== "pending") {
    return state;
  }
  const storage = await getCheckoutStorage();
  const saved = await storage.getDocument(events, id);
  if (!saved || saved.deletedAt) {
    return "ignored";
  }
  assertStripeEventIdentity(saved.doc, id);
  return settleStripeCheckout(id, recordedNotice.parse(saved.doc), stripe, recoveryGuard);
}

export async function recheckStripeCheckoutEvents(attemptId: string, stripe: StripeCheckoutClient) {
  const storage = await getCheckoutStorage();
  // Only recheck deliveries that arrived before the Session ID was saved.
  const { items } = await storage.queryDocuments({
    collections: [events],
    where: [
      { field: "checkoutAttemptId", value: attemptId, scalar: true },
      {
        field: "processingState",
        op: "in",
        value: ["awaiting_attempt", "awaiting_session", "pending"],
        scalar: true,
      },
    ],
  });
  for (const { id } of items) {
    await processRecordedEvent(id, attemptId, stripe);
  }
}

export async function retryRecordedStripeEvent(
  id: string,
  recoveryGuard?: RecoveryGuard,
): Promise<ProcessingState> {
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(events, id);
  if (!row || row.deletedAt) {
    throw new CmsError("Confirmation not found.", "NOT_FOUND");
  }
  if (recoveryGuard) {
    const checkoutId = z.string().min(1).parse(row.doc.checkoutAttemptId);
    await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(attempts, checkoutId);
      const event = await tx.getDocument(events, id);
      if (
        !attempt ||
        attempt.deletedAt ||
        !event ||
        event.deletedAt ||
        event.doc.checkoutAttemptId !== checkoutId
      ) {
        throw new CmsError("Recovery target not found.", "NOT_FOUND");
      }
      await requireRecoveryGuard(recoveryGuard, tx, checkoutId);
      assertStripeEventIdentity(event.doc, id);
    });
  }
  assertStripeEventIdentity(row.doc, id);
  const state = processingState.parse(row.doc.processingState);
  if (state === "ignored" || state === "processed") {
    return state;
  }
  const notice = recordedNotice.parse(row.doc);
  const stripe = createStripeCheckoutClient();
  if (
    stripe.livemode !== notice.livemode ||
    (await stripe.accountId()) !== notice.stripeAccountId
  ) {
    return state;
  }
  return processRecordedEvent(id, notice.checkoutAttemptId, stripe, undefined, recoveryGuard);
}

export async function handleStripeCheckoutWebhook(
  request: Request,
  options?: StripeWebhookOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const connectSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim();
  if (!secret && !connectSecret) {
    return new Response(null, { status: 503 });
  }
  const signatureHeader = request.headers.get("stripe-signature");
  if (!signatureHeader) {
    return new Response(null, { status: 400 });
  }
  if (options?.admit) {
    try {
      const decision = await options.admit(request);
      if (decision.allowed !== true) {
        const seconds = decision.retryAfterSeconds;
        const headers = new Headers();
        if (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0) {
          headers.set("retry-after", String(Math.min(seconds, 86_400)));
        }
        return new Response(null, { status: 503, headers });
      }
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  const body = await readWebhookBody(request);
  if (body.kind === "too_large") {
    return new Response(null, { status: 413 });
  }
  if (body.kind === "invalid") {
    return new Response(null, { status: 400 });
  }
  const input = { rawBody: body.bytes, signatureHeader };
  const event = secret ? await verifyStripeEvent({ ...input, secret }) : null;
  const connectEvent =
    connectSecret && (!event || event.account)
      ? await verifyStripeEvent({ ...input, secret: connectSecret })
      : null;
  if (connectEvent?.account && connectEvent.type.startsWith("payout.")) {
    try {
      const { reconcileStripeConnectPayout } = await import("./stripe-connect-payout.ts");
      await reconcileStripeConnectPayout(connectEvent);
      return new Response(null, { status: 204 });
    } catch {
      cmsLogger().warn("[tancommerce] Stripe Connect payout event will be retried", {
        stripeEventId: connectEvent.id,
      });
      return new Response(null, { status: 503 });
    }
  }
  if (!event) {
    return new Response(null, { status: connectEvent ? 204 : 400 });
  }
  if (event.account) {
    return new Response(null, { status: 204 });
  }
  if (stripeOrderDisputeEvent.safeParse(event.type).success) {
    try {
      const result = await observeStripeOrderDispute(event, createStripeCheckoutClient());
      return new Response(null, { status: result === "awaiting_order" ? 503 : 204 });
    } catch (error) {
      cmsLogger().warn("[tancommerce] Stripe order dispute will be retried", {
        reason: isCmsError(error) ? error.code : "INTERNAL",
      });
      return new Response(null, { status: 503 });
    }
  }
  const notice = normalize(event);
  if (!notice) {
    return new Response(null, { status: 204 });
  }
  try {
    const stripe = createStripeCheckoutClient();
    if (stripe.livemode !== notice.livemode) {
      return new Response(null, { status: 204 });
    }
    const stripeAccountId = await stripe.accountId();
    if (!/^acct_[a-zA-Z0-9]+$/.test(stripeAccountId)) {
      return new Response(null, { status: 503 });
    }
    const state = await recordDelivery({ ...notice, stripeAccountId }, stripe);
    return new Response(null, { status: state === "ignored" || state === "processed" ? 204 : 503 });
  } catch (error) {
    cmsLogger().warn("[tancommerce] Stripe checkout event will be retried", {
      checkoutAttemptId: notice.checkoutAttemptId,
      stripeEventId: notice.stripeEventId,
      reason: isCmsError(error) ? error.code : "INTERNAL",
    });
    return new Response(null, { status: 503 });
  }
}

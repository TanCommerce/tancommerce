import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { orderCollection, paymentExceptionCollection } from "./collections/index.ts";

const context = systemContext("record a payment fulfillment exception");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const orderIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const deliverySchema = z
  .strictObject({
    generation: z.int().nonnegative(),
    attempts: z.int().nonnegative().max(1_000_000),
    state: z.enum(["sending", "retry", "sent"]),
    leaseHash: z.hash("sha256").optional(),
    leaseUntil: z.int().positive().optional(),
    nextAttemptAt: z.int().nonnegative(),
    lastSentAt: z.int().positive().optional(),
  })
  .refine(
    (delivery) =>
      (delivery.state === "sending") ===
      (delivery.leaseHash !== undefined && delivery.leaseUntil !== undefined),
  )
  .refine((delivery) => (delivery.leaseHash === undefined) === (delivery.leaseUntil === undefined));
const stateSchema = z
  .strictObject({
    orderId: orderIdSchema,
    provider: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    kind: z.literal("paid_stock_unavailable"),
    status: z.enum(["open", "resolved"]),
    createdAt: z.int().positive(),
    resolvedAt: z.int().positive().optional(),
    acknowledgement: z
      .strictObject({ actor: z.string().min(1).max(256), at: z.int().positive() })
      .optional(),
    notification: z.enum(["not_configured", "pending", "delivered", "failed"]),
    deliveries: z
      .strictObject({ initial: deliverySchema.optional(), escalation: deliverySchema.optional() })
      .optional(),
  })
  .refine((state) => (state.status === "resolved") === (state.resolvedAt !== undefined));

function exceptionId(orderId: string) {
  return `payment-exception-${createHash("sha256")
    .update(JSON.stringify(["paid_stock_unavailable", orderId]))
    .digest("hex")}`;
}
function staffView(state: z.infer<typeof stateSchema>) {
  const { deliveries: _deliveries, ...view } = state;
  return view;
}

/** Called inside the same transaction as the paid order and stock outcome. */
export async function recordPaidStockException(
  tx: StorageOps,
  value: { orderId: string; provider: string },
) {
  const state = stateSchema.parse({
    ...value,
    kind: "paid_stock_unavailable",
    status: "open",
    createdAt: Date.now(),
    notification: "not_configured",
  });
  const id = exceptionId(state.orderId);
  const previous = await tx.getDocument(paymentExceptionCollection.name, id);
  if (previous) {
    const parsed = stateSchema.safeParse(previous.doc.exception);
    if (
      previous.deletedAt ||
      !parsed.success ||
      parsed.data.orderId !== state.orderId ||
      parsed.data.provider !== state.provider
    ) {
      throw new Error("Payment exception is inconsistent");
    }
    return;
  }
  await commitDocument(
    paymentExceptionCollection.name,
    id,
    { exception: state, published: false },
    {
      ctx: context,
      actor: "tancommerce-payment-exception",
      expectedRevision: 0,
      expectedPendingVersion: 0,
    },
  );
}

/** Preserve the historical exception when an authorized retry allocates stock. */
export async function resolvePaidStockException(tx: StorageOps, orderId: string) {
  const id = exceptionId(orderIdSchema.parse(orderId));
  const row = await tx.getDocument(paymentExceptionCollection.name, id);
  if (!row) {
    return;
  }
  const state = stateSchema.parse(row.doc.exception);
  if (row.deletedAt || state.orderId !== orderId) {
    throw new Error("Payment exception is inconsistent");
  }
  if (state.status === "resolved") {
    return;
  }
  await commitDocument(
    paymentExceptionCollection.name,
    id,
    { ...row.doc, exception: { ...state, status: "resolved", resolvedAt: Date.now() } },
    {
      ctx: context,
      actor: "tancommerce-payment-exception",
      expectedRevision: z.int().positive().parse(row.doc._revision),
      expectedPendingVersion: 0,
    },
  );
}

/** Resolve permission against the order while holding the same transaction as the read. */
export async function readPaymentException(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = orderIdSchema.parse(value.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Payment exception authorization is unavailable.", "INTERNAL");
    }
    if (!order || order.deletedAt || !allowed) {
      throw new CmsError("Payment exception not found.", "NOT_FOUND");
    }
    const row = await transaction.getDocument(
      paymentExceptionCollection.name,
      exceptionId(orderId),
    );
    if (!row) {
      return null;
    }
    const state = stateSchema.safeParse(row.doc.exception);
    if (
      row.deletedAt ||
      !state.success ||
      state.data.orderId !== orderId ||
      order.doc.checkoutAttemptId !== orderId
    ) {
      throw new CmsError("Payment exception is inconsistent.", "CONFLICT");
    }
    return staffView(state.data);
  });
}

/** Acknowledgement records the host-authorized staff actor without resolving the exception. */
export async function acknowledgePaymentException(value: {
  orderId: string;
  actor: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = orderIdSchema.parse(value.orderId);
  const actor = z
    .string()
    .min(1)
    .max(256)
    .refine((v) => v === v.trim())
    .parse(value.actor);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Payment exception authorization is unavailable.", "INTERNAL");
    }
    if (!order || order.deletedAt || !allowed) {
      throw new CmsError("Payment exception not found.", "NOT_FOUND");
    }
    const row = await transaction.getDocument(
      paymentExceptionCollection.name,
      exceptionId(orderId),
    );
    const parsed = stateSchema.safeParse(row?.doc.exception);
    if (
      !row ||
      row.deletedAt ||
      !parsed.success ||
      parsed.data.orderId !== orderId ||
      order.doc.checkoutAttemptId !== orderId
    ) {
      throw new CmsError("Payment exception not found.", "NOT_FOUND");
    }
    if (parsed.data.status !== "open") {
      throw new CmsError("Payment exception is already resolved.", "CONFLICT");
    }
    if (parsed.data.acknowledgement) {
      return staffView(parsed.data);
    }
    const next = { ...parsed.data, acknowledgement: { actor, at: Date.now() } };
    await commitDocument(
      paymentExceptionCollection.name,
      row.id,
      { ...row.doc, exception: next },
      {
        ctx: context,
        actor,
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return staffView(next);
  });
}

/** Recheck each host-selected order against the current grant in its own transaction. */
export async function listPaymentExceptions(value: {
  orderIds: Array<string>;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderIds = z.array(orderIdSchema).max(100).parse(value.orderIds);
  if (new Set(orderIds).size !== orderIds.length) {
    throw new CmsError("Invalid payment exception page.", "CONFLICT");
  }
  const storage = await getCheckoutStorage();
  const items: Array<ReturnType<typeof staffView>> = [];
  for (const orderId of orderIds) {
    const selected = await storage.transaction(async (transaction) => {
      const order = await transaction.getDocument(orderCollection.name, orderId);
      let allowed: boolean;
      try {
        allowed = (await value.authorize({ transaction, orderId })) === true;
      } catch {
        throw new CmsError("Payment exception authorization is unavailable.", "INTERNAL");
      }
      if (!allowed || !order || order.deletedAt) {
        return null;
      }
      const row = await transaction.getDocument(
        paymentExceptionCollection.name,
        exceptionId(orderId),
      );
      if (!row) {
        return null;
      }
      const state = stateSchema.safeParse(row.doc.exception);
      if (
        row.deletedAt ||
        !state.success ||
        state.data.orderId !== orderId ||
        order.doc.checkoutAttemptId !== orderId
      ) {
        throw new CmsError("Payment exception is inconsistent.", "CONFLICT");
      }
      return staffView(state.data);
    });
    if (selected) {
      items.push(selected);
    }
  }
  return items;
}

/** Trusted worker; the host's delivery channel must honor the supplied idempotency key. */
export async function processPaymentExceptionNotification(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
  notify?: (input: {
    idempotencyKey: string;
    orderId: string;
    provider: string;
    kind: "paid_stock_unavailable";
    stage: "initial" | "escalation";
  }) => Promise<void>;
  alertAfterMs?: number;
  escalateAfterMs?: number;
  repeatMs?: number;
  leaseMs?: number;
}) {
  const orderId = orderIdSchema.parse(value.orderId);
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
  const repeatMs = z
    .int()
    .min(60_000)
    .max(2_592_000_000)
    .parse(value.repeatMs ?? 86_400_000);
  const leaseMs = z
    .int()
    .min(1000)
    .max(3_600_000)
    .parse(value.leaseMs ?? 60_000);
  const notify = value.notify;
  const storage = await getCheckoutStorage();
  const id = exceptionId(orderId);
  const token = randomBytes(32).toString("hex");
  const claim = await storage.transaction(async (tx) => {
    const order = await tx.getDocument(orderCollection.name, orderId);
    const row = await tx.getDocument(paymentExceptionCollection.name, id);
    const parsed = stateSchema.safeParse(row?.doc.exception);
    if (
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== orderId ||
      !row ||
      row.deletedAt ||
      !parsed.success ||
      parsed.data.orderId !== orderId
    ) {
      return null;
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction: tx, orderId })) === true;
    } catch {
      return null;
    }
    if (!allowed || parsed.data.status !== "open" || parsed.data.acknowledgement) {
      return null;
    }
    if (!notify) {
      if (parsed.data.notification !== "not_configured") {
        await commitDocument(
          paymentExceptionCollection.name,
          id,
          { ...row.doc, exception: { ...parsed.data, notification: "not_configured" } },
          {
            ctx: context,
            actor: "tancommerce-payment-exception",
            expectedRevision: z.int().positive().parse(row.doc._revision),
            expectedPendingVersion: 0,
          },
        );
      }
      return { missing: true as const };
    }
    const now = Date.now();
    const deliveries = parsed.data.deliveries ?? {};
    const due = (stage: "initial" | "escalation", delay: number) => {
      const previous = deliveries[stage];
      if (
        now < parsed.data.createdAt + delay ||
        (previous?.state === "sending" && previous.leaseUntil! > now) ||
        (previous && previous.nextAttemptAt > now) ||
        (stage === "initial" && previous?.state === "sent")
      ) {
        return false;
      }
      return true;
    };
    const stage = due("escalation", escalateAfterMs)
      ? "escalation"
      : due("initial", alertAfterMs)
        ? "initial"
        : null;
    if (!stage) {
      return null;
    }
    const previous = deliveries[stage];
    const generation =
      previous?.state === "sent" ? previous.generation + 1 : (previous?.generation ?? 0);
    const attempts = previous?.state === "sent" ? 1 : (previous?.attempts ?? 0) + 1;
    if (attempts > 1_000_000) {
      return null;
    }
    const next = {
      ...parsed.data,
      notification: "pending" as const,
      deliveries: {
        ...deliveries,
        [stage]: {
          generation,
          attempts,
          state: "sending" as const,
          leaseHash: digest(token),
          leaseUntil: now + leaseMs,
          nextAttemptAt: now,
        },
      },
    };
    await commitDocument(
      paymentExceptionCollection.name,
      id,
      { ...row.doc, exception: next },
      {
        ctx: context,
        actor: "tancommerce-payment-exception",
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return {
      stage,
      generation,
      attempts,
      provider: parsed.data.provider,
      kind: parsed.data.kind,
    } as const;
  });
  if (!claim) {
    return { status: "unavailable" as const };
  }
  if ("missing" in claim || !notify) {
    return { status: "not_configured" as const };
  }
  const idempotencyKey = `payment-alert-${digest(JSON.stringify([id, claim.stage, claim.generation]))}`;
  let sent = false;
  try {
    await notify({
      idempotencyKey,
      orderId,
      provider: claim.provider,
      kind: claim.kind,
      stage: claim.stage,
    });
    sent = true;
  } catch {
    /* Retry without retaining provider error text. */
  }
  const saved = await storage.transaction(async (tx) => {
    await tx.getDocument(orderCollection.name, orderId);
    const row = await tx.getDocument(paymentExceptionCollection.name, id);
    const state = stateSchema.safeParse(row?.doc.exception);
    const delivery = state.success ? state.data.deliveries?.[claim.stage] : undefined;
    if (
      !row ||
      row.deletedAt ||
      !state.success ||
      !delivery ||
      delivery.state !== "sending" ||
      delivery.generation !== claim.generation ||
      !delivery.leaseHash ||
      !timingSafeEqual(Buffer.from(delivery.leaseHash, "hex"), Buffer.from(digest(token), "hex"))
    ) {
      return false;
    }
    const now = Date.now();
    const backoff = Math.min(3_600_000, 30_000 * 2 ** Math.min(delivery.attempts - 1, 7));
    const nextDelivery = {
      generation: delivery.generation,
      attempts: delivery.attempts,
      state: sent ? ("sent" as const) : ("retry" as const),
      nextAttemptAt: sent
        ? claim.stage === "escalation"
          ? now + repeatMs
          : Number.MAX_SAFE_INTEGER
        : now + backoff,
      ...(sent && { lastSentAt: now }),
    };
    const next = {
      ...state.data,
      notification: sent ? ("delivered" as const) : ("failed" as const),
      deliveries: { ...state.data.deliveries, [claim.stage]: nextDelivery },
    };
    await commitDocument(
      paymentExceptionCollection.name,
      id,
      { ...row.doc, exception: next },
      {
        ctx: context,
        actor: "tancommerce-payment-exception",
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return true;
  });
  return saved
    ? { status: sent ? ("delivered" as const) : ("retry" as const), stage: claim.stage }
    : { status: "lease_lost" as const };
}

/** Bounded discovery for a host scheduler; restart at the first page after reaching the end. */
export async function recoverPaymentExceptionNotifications(
  value: Omit<Parameters<typeof processPaymentExceptionNotification>[0], "orderId"> & {
    cursor?: string;
    limit?: number;
  },
) {
  const cursor =
    value.cursor === undefined
      ? undefined
      : z
          .string()
          .regex(/^payment-exception-[a-f0-9]{64}$/)
          .parse(value.cursor);
  const limit = z
    .int()
    .min(1)
    .max(100)
    .parse(value.limit ?? 25);
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [paymentExceptionCollection.name],
    where: cursor ? [{ field: "id", op: "gt", value: cursor }] : [],
    sort: { field: "id", dir: "asc" },
    limit: limit + 1,
  });
  const scanned = page.items.slice(0, limit);
  const items: Array<{ orderId: string; status: string }> = [];
  for (const row of scanned) {
    const state = stateSchema.safeParse(row.doc.exception);
    if (!state.success || row.id !== exceptionId(state.data.orderId)) {
      throw new Error("Payment exception is inconsistent");
    }
    const result = await processPaymentExceptionNotification({
      ...value,
      orderId: state.data.orderId,
    });
    // Do not return identifiers outside the authorized scope.
    if (result.status !== "unavailable") {
      items.push({ orderId: state.data.orderId, status: result.status });
    }
  }
  return { items, nextCursor: page.items.length > limit ? (scanned.at(-1)?.id ?? null) : null };
}

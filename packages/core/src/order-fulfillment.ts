import { requireStripeBalanceForFulfillment } from "./stripe-dispute-accounting.ts";
import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation, readStockReservations } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const lines = z
  .array(z.strictObject({ variantId: id, quantity: z.int().positive().safe() }))
  .min(1)
  .max(500)
  .refine((items) => new Set(items.map((item) => item.variantId)).size === items.length);
const tracking = z.strictObject({
  carrier: z.string().trim().min(1).max(100),
  number: z.string().trim().min(1).max(200),
  url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .optional(),
});
export const recordOrderFulfillmentInput = z.strictObject({
  orderId: id,
  requestId: z.uuid(),
  lines,
  tracking: tracking.optional(),
});
const voidRecord = z.strictObject({
  requestId: z.uuid(),
  actorId: id,
  recordedAt: z.iso.datetime(),
});
export const voidOrderFulfillmentInput = z.strictObject({
  orderId: id,
  requestId: z.uuid(),
  fulfillmentId: z.uuid(),
});
const entry = z.strictObject({
  requestId: z.uuid(),
  actorId: id,
  lines,
  tracking: tracking.optional(),
  recordedAt: z.iso.datetime(),
  voided: voidRecord.optional(),
});
const ledger = z.array(entry).max(1000);
const orderLines = z
  .array(
    z.object({
      variantId: id,
      quantity: z.int().positive().safe(),
      backorderedQuantity: z.int().positive().safe().optional(),
    }),
  )
  .min(1)
  .max(500);
export type OrderFulfillmentRecord = z.infer<typeof entry>;
type Entry = OrderFulfillmentRecord;

function readState(value: { items?: unknown; fulfillmentLedger?: unknown }) {
  const parsedLines = orderLines.safeParse(value.items);
  const rawLedger = value.fulfillmentLedger;
  const parsedLedger = ledger.safeParse(
    rawLedger === null || rawLedger === undefined || z.strictObject({}).safeParse(rawLedger).success
      ? []
      : rawLedger,
  );
  if (!parsedLines.success || !parsedLedger.success) {
    throw new CmsError("Order fulfillment data is unavailable.", "CONFLICT");
  }
  const remaining = new Map<string, number>();
  for (const item of parsedLines.data) {
    if (remaining.has(item.variantId) || (item.backorderedQuantity ?? 0) > item.quantity) {
      throw new CmsError("Order fulfillment data is unavailable.", "CONFLICT");
    }
    remaining.set(item.variantId, item.quantity - (item.backorderedQuantity ?? 0));
  }
  const requests = new Set<string>();
  for (const record of parsedLedger.data) {
    if (requests.has(record.requestId)) {
      throw new CmsError("Order fulfillment data is unavailable.", "CONFLICT");
    }
    requests.add(record.requestId);
    if (record.voided) {
      if (requests.has(record.voided.requestId)) {
        throw new CmsError("Order fulfillment data is unavailable.", "CONFLICT");
      }
      requests.add(record.voided.requestId);
      continue;
    }
    for (const line of record.lines) {
      const quantity = remaining.get(line.variantId);
      if (quantity === undefined || quantity < line.quantity) {
        throw new CmsError("Order fulfillment data is unavailable.", "CONFLICT");
      }
      remaining.set(line.variantId, quantity - line.quantity);
    }
  }
  return { records: parsedLedger.data, remaining, items: parsedLines.data };
}

function canonical(record: Pick<Entry, "actorId" | "lines" | "tracking">) {
  return JSON.stringify({
    actorId: record.actorId,
    lines: [...record.lines].sort((a, b) => a.variantId.localeCompare(b.variantId)),
    tracking: record.tracking ?? null,
  });
}

/** Record a staff-confirmed shipment against the paid single-store order snapshot. */
export async function recordAuthorizedOrderFulfillment(value: {
  input: z.infer<typeof recordOrderFulfillmentInput>;
  actorId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const input = recordOrderFulfillmentInput.parse(value.input);
  const actorId = id.parse(value.actorId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const order = await tx.getDocument(orderCollection.name, input.orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published !== false ||
      order.doc.checkoutAttemptId !== input.orderId
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction: tx, orderId: input.orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, input.orderId);
    if (!attempt || attempt.deletedAt) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    if (hasMarketplaceState(attempt.doc) || hasMarketplaceState(order.doc)) {
      throw new CmsError("Marketplace fulfillment uses its seller workflow.", "CONFLICT");
    }
    const state = readState(order.doc);
    if (state.records.some((record) => record.voided?.requestId === input.requestId)) {
      throw new CmsError("Fulfillment request identity was reused.", "CONFLICT");
    }
    const previous = state.records.find((record) => record.requestId === input.requestId);
    if (previous) {
      if (previous.voided) {
        throw new CmsError("This fulfillment record was voided.", "CONFLICT");
      }
      if (
        canonical(previous) !== canonical({ actorId, lines: input.lines, tracking: input.tracking })
      ) {
        throw new CmsError("Fulfillment request identity was reused.", "CONFLICT");
      }
      return {
        status: "recorded" as const,
        complete: order.doc.status === "fulfilled",
        record: previous,
      };
    }
    let paymentStatus: string;
    try {
      const reservation = readReservation(attempt.doc);
      paymentStatus = reservation.paymentStatus;
      const stock = readStockReservations(reservation);
      if (
        stock.length !== state.items.length ||
        stock.some((line) => {
          const item = state.items.find((candidate) => candidate.variantId === line.variantId);
          return (
            !item ||
            item.quantity !== line.reservedQuantity + line.backorderedQuantity ||
            (item.backorderedQuantity ?? 0) !== line.backorderedQuantity
          );
        })
      ) {
        throw new Error("Order quantities do not match checkout.");
      }
    } catch {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    if (
      !["paid", "no_payment_required"].includes(paymentStatus) ||
      order.doc.paymentStatus !== paymentStatus ||
      order.doc.fulfillmentStatus !== "ready" ||
      !["processing", "paid"].includes(String(order.doc.status)) ||
      state.records.length >= 1000
    ) {
      throw new CmsError("Order is not eligible for fulfillment.", "CONFLICT");
    }
    await requireStripeBalanceForFulfillment(tx, input.orderId, order.doc, attempt.doc);
    for (const line of input.lines) {
      const available = state.remaining.get(line.variantId);
      if (available === undefined || line.quantity > available) {
        throw new CmsError(
          "Fulfillment quantity exceeds the available order quantity.",
          "CONFLICT",
        );
      }
      state.remaining.set(line.variantId, available - line.quantity);
    }
    // A backordered unit has not been confirmed available by this workflow.
    const complete =
      [...state.remaining.values()].every((quantity) => quantity === 0) &&
      state.items.every((item) => !item.backorderedQuantity);
    const record = entry.parse({
      requestId: input.requestId,
      actorId,
      lines: input.lines,
      ...(input.tracking ? { tracking: input.tracking } : null),
      recordedAt: new Date().toISOString(),
    });
    await putTransactionalDocument({
      tx,
      collection: orderCollection.name,
      id: input.orderId,
      title: String(order.doc.orderNumber),
      existing: order,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      document: {
        ...order.doc,
        fulfillmentLedger: [...state.records, record],
        ...(complete ? { status: "fulfilled" } : null),
        ...(complete ? { completedAt: record.recordedAt } : null),
        published: false,
      },
    });
    return { status: "recorded" as const, complete, record };
  });
}

export function readOrderFulfillmentLedger(value: {
  items?: unknown;
  fulfillmentLedger?: unknown;
}) {
  return readState(value).records;
}

/** Void a mistaken local record without cancelling a carrier shipment. */
export async function voidAuthorizedOrderFulfillment(value: {
  input: z.infer<typeof voidOrderFulfillmentInput>;
  actorId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const input = voidOrderFulfillmentInput.parse(value.input);
  const actorId = id.parse(value.actorId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const order = await tx.getDocument(orderCollection.name, input.orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published !== false ||
      order.doc.checkoutAttemptId !== input.orderId
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction: tx, orderId: input.orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, input.orderId);
    if (!attempt || attempt.deletedAt) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    if (hasMarketplaceState(attempt.doc) || hasMarketplaceState(order.doc)) {
      throw new CmsError("Marketplace fulfillment uses its seller workflow.", "CONFLICT");
    }
    const state = readState(order.doc);
    const target = state.records.find((record) => record.requestId === input.fulfillmentId);
    if (!target) {
      throw new CmsError("Fulfillment record not found.", "NOT_FOUND");
    }
    if (target.voided?.requestId === input.requestId && target.voided.actorId === actorId) {
      return { status: "voided" as const, record: target };
    }
    if (
      target.voided ||
      state.records.some(
        (record) =>
          record.requestId === input.requestId || record.voided?.requestId === input.requestId,
      )
    ) {
      throw new CmsError("Fulfillment request identity was reused.", "CONFLICT");
    }
    let paymentStatus: string;
    try {
      paymentStatus = readReservation(attempt.doc).paymentStatus;
    } catch {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    if (
      !["paid", "no_payment_required"].includes(paymentStatus) ||
      order.doc.paymentStatus !== paymentStatus ||
      order.doc.fulfillmentStatus !== "ready" ||
      !["processing", "paid", "fulfilled"].includes(String(order.doc.status))
    ) {
      throw new CmsError("Order is not eligible for fulfillment changes.", "CONFLICT");
    }
    const updated = {
      ...target,
      voided: { requestId: input.requestId, actorId, recordedAt: new Date().toISOString() },
    };
    await putTransactionalDocument({
      tx,
      collection: orderCollection.name,
      id: input.orderId,
      title: String(order.doc.orderNumber),
      existing: order,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      document: {
        ...order.doc,
        fulfillmentLedger: state.records.map((record) => (record === target ? updated : record)),
        ...(order.doc.status === "fulfilled" ? { status: "processing" } : null),
        published: false,
      },
    });
    return { status: "voided" as const, record: updated };
  });
}

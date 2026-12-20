import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";

const revisionSchema = z.int().positive().safe();
const orderAdministrationContext = systemContext("complete an authorized single-store order");

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const statusSchema = z.enum([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
const paymentStatusSchema = z.enum([
  "unpaid",
  "authorized",
  "paid",
  "no_payment_required",
  "failed",
  "refunded",
  "partially_refunded",
]);
const fulfillmentStatusSchema = z.enum(["ready", "exception"]);
const orderLineSchema = z
  .object({
    variantId: idSchema,
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().positive().safe().optional(),
    unitAmount: z.int().nonnegative().safe(),
  })
  .refine(
    (item) => item.backorderedQuantity === undefined || item.backorderedQuantity <= item.quantity,
  );

export type StoreOrderSummary = {
  orderId: string;
  orderNumber: string;
  status: z.infer<typeof statusSchema>;
  paymentStatus: z.infer<typeof paymentStatusSchema>;
  fulfillmentStatus: z.infer<typeof fulfillmentStatusSchema>;
  amount: number;
  currency: string;
  itemCount: number;
};

export type StoreOrderDetail = StoreOrderSummary & {
  customerEmail?: string;
  items: Array<z.infer<typeof orderLineSchema>>;
};

function readOrderFields(orderId: string, value: unknown): StoreOrderDetail {
  const parsed = z
    .object({
      orderNumber: z.string().trim().min(1).max(256),
      customerEmail: z.preprocess(
        (email) => (email === "" ? undefined : email),
        z.email().max(254).optional(),
      ),
      status: statusSchema,
      paymentStatus: paymentStatusSchema,
      fulfillmentStatus: fulfillmentStatusSchema,
      amount: z.int().nonnegative().safe(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      items: z.array(orderLineSchema).max(500),
    })
    .safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Order data is unavailable.", "CONFLICT");
  }
  return {
    orderId,
    orderNumber: parsed.data.orderNumber,
    status: parsed.data.status,
    paymentStatus: parsed.data.paymentStatus,
    fulfillmentStatus: parsed.data.fulfillmentStatus,
    amount: parsed.data.amount,
    currency: parsed.data.currency,
    itemCount: parsed.data.items.length,
    ...(parsed.data.customerEmail ? { customerEmail: parsed.data.customerEmail } : null),
    items: parsed.data.items.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      ...(item.backorderedQuantity !== undefined
        ? { backorderedQuantity: item.backorderedQuantity }
        : null),
      unitAmount: item.unitAmount,
    })),
  };
}

async function readAuthorizedStoreOrderRecord(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(value.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (!order || order.deletedAt || order.doc.published === true) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    const placedAt = z.iso.datetime().safeParse(order.doc.placedAt);
    return {
      detail: readOrderFields(orderId, order.doc),
      ...(placedAt.success ? { placedAt: placedAt.data } : null),
    };
  });
}

export async function readAuthorizedStoreOrder(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  return (await readAuthorizedStoreOrderRecord(value)).detail;
}

/** Read a sanitized order summary and placement timestamp for date-filtered reports. */
export async function readAuthorizedStoreOrderForReport(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const { detail, placedAt } = await readAuthorizedStoreOrderRecord(value);
  if (!placedAt) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return { summary: storeOrderSummary(detail), placedAt };
}

export function storeOrderSummary(detail: StoreOrderDetail): StoreOrderSummary {
  return {
    orderId: detail.orderId,
    orderNumber: detail.orderNumber,
    status: detail.status,
    paymentStatus: detail.paymentStatus,
    fulfillmentStatus: detail.fulfillmentStatus,
    amount: detail.amount,
    currency: detail.currency,
    itemCount: detail.itemCount,
  };
}

/** Mark a paid, single-store order complete without changing payment or inventory state. */
export async function markAuthorizedStoreOrderFulfilled(value: {
  orderId: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const orderId = idSchema.parse(value.orderId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (
      !order ||
      order.deletedAt ||
      order.doc.published === true ||
      order.doc.checkoutAttemptId !== orderId
    ) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }

    let allowed: boolean;
    try {
      allowed = (await value.authorize({ transaction, orderId })) === true;
    } catch {
      throw new CmsError("Order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }

    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    if (!attempt || attempt.deletedAt) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    if (hasMarketplaceState(attempt.doc)) {
      throw new CmsError("Marketplace fulfillment uses its seller workflow.", "CONFLICT");
    }

    let reservation: ReturnType<typeof readReservation>;
    try {
      reservation = readReservation(attempt.doc);
    } catch {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    const status = statusSchema.safeParse(order.doc.status);
    const paymentStatus = paymentStatusSchema.safeParse(order.doc.paymentStatus);
    const fulfillmentStatus = fulfillmentStatusSchema.safeParse(order.doc.fulfillmentStatus);
    if (!status.success || !paymentStatus.success || !fulfillmentStatus.success) {
      throw new CmsError("Order data is unavailable.", "CONFLICT");
    }
    if (
      reservation.paymentStatus !== paymentStatus.data ||
      !["paid", "no_payment_required"].includes(paymentStatus.data) ||
      fulfillmentStatus.data !== "ready"
    ) {
      throw new CmsError("Order is not eligible for completion.", "CONFLICT");
    }
    if (status.data === "fulfilled") {
      return { status: "already_fulfilled" as const };
    }
    if (status.data !== "processing" && status.data !== "paid") {
      throw new CmsError("Order is not eligible for completion.", "CONFLICT");
    }

    await commitDocument(
      orderCollection.name,
      orderId,
      { ...order.doc, status: "fulfilled", published: false },
      {
        actor: "tancommerce-order-admin",
        ctx: orderAdministrationContext,
        expectedRevision: revisionSchema.parse(order.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { status: "fulfilled" as const };
  });
}

import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { orderCollection } from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";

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
const orderLineSchema = z.object({
  variantId: idSchema,
  quantity: z.int().positive().safe(),
  unitAmount: z.int().nonnegative().safe(),
});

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
      customerEmail: z.email().max(254).optional(),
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
      unitAmount: item.unitAmount,
    })),
  };
}

export async function readAuthorizedStoreOrder(value: {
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
    return readOrderFields(orderId, order.doc);
  });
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

import { formatCurrencyDecimal } from "./currency-minor-units.ts";
import { requirePosReceiptPolicy } from "./pos-store-settings.ts";
import { createHash } from "node:crypto";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { orderEmailBody, safeOrderNumber } from "./customer-order-email.ts";
import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { getCheckoutStorage, posCashReceiptSchema, readReservation } from "./checkout-store.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const cashIdentity = posCashReceiptSchema;
const orderIdentity = z.object({
  salesChannel: z.literal("pos"),
  posLocationId: id,
  posStoreId: id,
  checkoutAttemptId: id,
  orderNumber: id,
  amount: z.int().nonnegative().safe(),
  currency: z.string().length(3),
  paymentStatus: z.enum(["paid", "no_payment_required", "partially_refunded", "refunded"]),
  status: z.string(),
  placedAt: z.iso.datetime(),
  published: z.literal(false),
  posCash: cashIdentity,
  items: z
    .array(
      z.object({
        variantId: id,
        quantity: z.int().positive().safe(),
        unitAmount: z.int().nonnegative().safe(),
      }),
    )
    .max(100),
});

async function readPosOrder(
  transaction: StorageOps,
  storeId: string,
  locationId: string,
  orderId: string,
) {
  const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
  if (!attempt || attempt.deletedAt || attempt.doc.storeId !== storeId) {
    throw new CmsError("POS order not found.", "NOT_FOUND");
  }
  const order = await transaction.getDocument(orderCollection.name, orderId);
  const parsed = orderIdentity.safeParse(order?.doc);
  if (
    !order ||
    order.deletedAt ||
    !parsed.success ||
    parsed.data.posStoreId !== storeId ||
    parsed.data.posLocationId !== locationId ||
    parsed.data.posCash.locationId !== locationId ||
    parsed.data.checkoutAttemptId !== orderId
  ) {
    throw new CmsError("POS order not found.", "NOT_FOUND");
  }
  const receipt = cashIdentity.safeParse(attempt.doc.posCash);
  if (!receipt.success || JSON.stringify(receipt.data) !== JSON.stringify(parsed.data.posCash)) {
    throw new CmsError("POS order receipt is unavailable.", "CONFLICT");
  }
  const reservation = readReservation(attempt.doc);
  const { amount, currency, paymentStatus, posCash } = parsed.data;
  if (
    reservation.reservationState !== "consumed" ||
    !["paid", "no_payment_required"].includes(reservation.paymentStatus) ||
    reservation.quote.payableAmount !== amount ||
    reservation.quote.currency !== currency ||
    (parsed.data.items.length === 0 &&
      !reservation.quote.adjustments?.fees?.some(
        ({ id, amount }) => id.startsWith("pos_custom_") && amount > 0,
      )) ||
    posCash.currency !== currency ||
    posCash.receivedAmount - posCash.changeAmount !== amount ||
    parsed.data.items.length !== reservation.quote.items.length ||
    parsed.data.items.some(
      (line, index) =>
        line.variantId !== reservation.quote.items[index]?.variantId ||
        line.quantity !== reservation.quote.items[index]?.quantity,
    ) ||
    parsed.data.items.reduce(
      (sum, line) => sum + BigInt(line.unitAmount) * BigInt(line.quantity),
      0n,
    ) !== BigInt(reservation.quote.subtotal) ||
    (paymentStatus === "no_payment_required" && amount !== 0)
  ) {
    throw new CmsError("POS order receipt is unavailable.", "CONFLICT");
  }
  return {
    orderId,
    orderNumber: parsed.data.orderNumber,
    placedAt: parsed.data.placedAt,
    status: parsed.data.status,
    paymentStatus,
    amount,
    currency,
    items: parsed.data.items,
    subtotal: reservation.quote.subtotal,
    adjustments: reservation.quote.adjustments,
    cashReceived: posCash.receivedAmount,
    changeAmount: posCash.changeAmount,
  };
}

/** Call only after authorizing the staff session for the requested location. */
export async function getPosOrderReceipt(storeId: string, locationId: string, orderId: string) {
  const storage = await getCheckoutStorage();
  return readPosOrder(storage, storeId, locationId, orderId);
}

/** The cursor is scoped by the server query and every result is revalidated. */
export async function listPosOrderHistory(
  storeId: string,
  locationId: string,
  limit: number,
  cursor?: string,
) {
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [orderCollection.name],
    where: [
      { field: "salesChannel", value: "pos", scalar: true },
      { field: "posStoreId", value: storeId, scalar: true },
      { field: "posLocationId", value: locationId, scalar: true },
    ],
    sort: { field: "placedAt", dir: "desc" },
    limit,
    offset: cursor ? Number(cursor) : 0,
  });
  const items = [];
  for (const { id: orderId } of page.items) {
    const receipt = await getPosOrderReceipt(storeId, locationId, orderId);
    items.push({
      orderId,
      orderNumber: receipt.orderNumber,
      placedAt: receipt.placedAt,
      status: receipt.status,
      paymentStatus: receipt.paymentStatus,
      amount: receipt.amount,
      currency: receipt.currency,
    });
  }
  const nextOffset = (cursor ? Number(cursor) : 0) + page.items.length;
  return { items, nextCursor: nextOffset < page.total ? String(nextOffset) : null };
}

function receiptAmount(amount: number, currency: string) {
  return `${currency} ${formatCurrencyDecimal(amount, currency)}`;
}

/** Send only to the address captured with the sale, using a stable delivery key. */
export async function sendPosOrderReceipt(storeId: string, locationId: string, orderId: string) {
  const store = await requirePosReceiptPolicy("email");
  const receipt = await getPosOrderReceipt(storeId, locationId, orderId);
  const storage = await getCheckoutStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  const email = z.email().max(254).safeParse(order?.doc.customerEmail);
  if (
    !order ||
    order.deletedAt ||
    order.doc.posStoreId !== storeId ||
    order.doc.posLocationId !== locationId ||
    !email.success
  ) {
    throw new CmsError("No receipt email was captured for this POS sale.", "CONFLICT");
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new CmsError("POS receipt email delivery is unavailable.", "CONFLICT");
  }
  const number = safeOrderNumber(receipt.orderNumber, orderId);
  const text = [
    store.name,
    [
      store.address.line1,
      store.address.line2,
      store.address.city,
      store.address.region,
      store.address.postalCode,
      store.address.country,
    ]
      .filter(Boolean)
      .join(", "),
    `Receipt for order ${number}`,
    ...receipt.items.map(
      (line) =>
        `${line.variantId} × ${line.quantity}: ${receiptAmount(line.unitAmount, receipt.currency)} each`,
    ),
    ...(receipt.adjustments?.fees ?? []).map(
      (fee) => `${fee.name}: ${receiptAmount(fee.grossAmount, receipt.currency)}`,
    ),
    `Total: ${receiptAmount(receipt.amount, receipt.currency)}`,
    `Cash received: ${receiptAmount(receipt.cashReceived, receipt.currency)} · Change: ${receiptAmount(receipt.changeAmount, receipt.currency)}`,
    `Payment status: ${receipt.paymentStatus}`,
  ].join("\n");
  const key = createHash("sha256")
    .update(JSON.stringify([storeId, orderId, "pos-receipt"]))
    .digest("hex");
  const body = orderEmailBody(text);
  try {
    await adapter.send({
      to: email.data,
      subject: `Receipt for order ${number}`,
      ...body,
      html: body.html.replaceAll("\n", "<br>"),
      idempotencyKey: `tancommerce-pos-receipt-${key}`,
    });
  } catch {
    throw new CmsError("POS receipt email delivery failed. Retry the same receipt.", "INTERNAL");
  }
  return { sent: true };
}

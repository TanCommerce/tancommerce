import { storedCheckoutNoteSchema } from "./checkout-note.ts";
import { readShopperDelivery } from "./order-shipping.ts";
import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { cartId } from "./cart-store.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { readProductPurchaseNotes } from "./product-purchase-notes.ts";
import { listOwnedCustomerOrderNotes } from "./order-notes.ts";
import { checkoutDestinationSchema, checkoutShippingStreetSchema } from "./checkout-destination.ts";
import type { ShopperOrderNote } from "./order-notes.ts";

const checkoutIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const migratedIdSchema = z.string().regex(/^migration-order-[a-f0-9]{64}$/);
export const shopperOrderIdSchema = z.union([checkoutIdSchema, migratedIdSchema]);
const migrationIdentitySchema = z.object({
  sourceKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  sourceOrderId: z.int().positive().safe(),
  sourceCustomerId: z.int().positive().safe(),
  targetCustomerId: z.string().min(1).max(256),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
const orderStatusSchema = z.enum([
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
    productId: z.string().min(1).max(256),
    variantId: z.string().min(1).max(256),
    attributeTermIds: variationTermIdsSchema.optional(),
    shopperHidden: z.literal(true).optional(),
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().positive().safe().optional(),
    unitAmount: z.int().nonnegative().safe(),
  })
  .refine(
    (item) => item.backorderedQuantity === undefined || item.backorderedQuantity <= item.quantity,
  );
const orderFieldsSchema = z.object({
  checkoutAttemptId: shopperOrderIdSchema,
  orderNumber: z.string().trim().min(1).max(256),
  status: orderStatusSchema,
  paymentStatus: paymentStatusSchema,
  fulfillmentStatus: fulfillmentStatusSchema,
  amount: z.int().nonnegative().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  items: z.array(orderLineSchema).max(500),
  pricingSnapshot: z.unknown().optional(),
  carrierShipments: z.unknown().optional(),
  fulfillmentLedger: z.unknown().optional(),
});

export type ShopperOrderSummary = {
  orderId: string;
  orderNumber: string;
  status: z.infer<typeof orderStatusSchema>;
  paymentStatus: z.infer<typeof paymentStatusSchema>;
  fulfillmentStatus: z.infer<typeof fulfillmentStatusSchema>;
  amount: number;
  currency: string;
  itemCount: number;
};

export type ShopperOrderDetail = ShopperOrderSummary &
  ReturnType<typeof readShopperDelivery> & {
    items: Array<z.infer<typeof orderLineSchema>>;
  };

function parseOrder(orderId: string, value: unknown): ShopperOrderDetail {
  const parsed = orderFieldsSchema.safeParse(value);
  if (!parsed.success || parsed.data.checkoutAttemptId !== orderId) {
    throw new CmsError("Order data is unavailable.", "CONFLICT");
  }
  const { data } = parsed;
  return {
    orderId,
    orderNumber: data.orderNumber,
    status: data.status,
    paymentStatus: data.paymentStatus,
    fulfillmentStatus: data.fulfillmentStatus,
    amount: data.amount,
    currency: data.currency,
    itemCount: data.items.filter((item) => !item.shopperHidden).length,
    items: data.items
      .filter((item) => !item.shopperHidden)
      .map(({ shopperHidden: _hidden, ...item }) => item),
    ...readShopperDelivery(data),
  };
}

function summary(detail: ShopperOrderDetail): ShopperOrderSummary {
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

type StoredOrderDocument = NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>["doc"];

function isOwnedMigratedOrder(id: string, doc: StoredOrderDocument, shopperKey: string) {
  return (
    migratedIdSchema.safeParse(id).success &&
    doc.checkoutAttemptId === id &&
    doc.published !== true &&
    doc.shopperKind === "account" &&
    doc.migrationShopperKey === shopperKey &&
    migrationIdentitySchema.safeParse(doc.migrationIdentity).success
  );
}

async function ownedOrder(
  transaction: StorageOps,
  name: string,
  owner: string,
  orderId: string,
  includeMigratedAccounts = false,
) {
  const shopperKey = cartId(name, owner);
  const order = await transaction.getDocument(orderCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.checkoutAttemptId !== orderId
  ) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
  if (migratedIdSchema.safeParse(orderId).success) {
    if (!includeMigratedAccounts || !isOwnedMigratedOrder(orderId, order.doc, shopperKey)) {
      throw new CmsError("Order not found.", "NOT_FOUND");
    }
    return parseOrder(order.id, order.doc);
  }
  const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
  if (
    !checkoutIdSchema.safeParse(orderId).success ||
    !attempt ||
    attempt.deletedAt ||
    attempt.doc.cartKey !== shopperKey
  ) {
    throw new CmsError("Order not found.", "NOT_FOUND");
  }
  return parseOrder(order.id, order.doc);
}

/** List only orders joined to the current owner's private checkout records. */
export async function listShopperOrders(
  name: string,
  owner: string,
  input: { cursor?: string; limit: number },
  includeMigratedAccounts = false,
) {
  const storage = await getCheckoutStorage();
  const shopperKey = cartId(name, owner);
  const pageSize = input.limit;
  const scanLimit = 250;

  return storage.transaction(async (transaction) => {
    const items: Array<ShopperOrderSummary> = [];
    let cursor = input.cursor;
    let lastScanned: string | undefined;
    let lastReturned: string | undefined;
    let scanned = 0;
    let exhausted = migratedIdSchema.safeParse(input.cursor).success;
    let hasAnotherOrder = false;

    while (scanned < scanLimit && !exhausted && !hasAnotherOrder) {
      const batchLimit = Math.min(50, scanLimit - scanned);
      const page = await transaction.queryDocuments({
        collections: [checkoutAttemptCollection.name],
        where: [
          { field: "cartKey", value: shopperKey, scalar: true },
          ...(cursor ? [{ field: "id", op: "gt" as const, value: cursor, scalar: true }] : []),
        ],
        sort: { field: "id", dir: "asc" },
        limit: batchLimit,
      });
      if (page.items.length === 0) {
        exhausted = true;
        break;
      }

      for (const candidate of page.items) {
        lastScanned = candidate.id;
        scanned += 1;
        const attempt = await transaction.getDocument(checkoutAttemptCollection.name, candidate.id);
        if (!attempt || attempt.deletedAt || attempt.doc.cartKey !== shopperKey) {
          continue;
        }
        const order = await transaction.getDocument(orderCollection.name, candidate.id);
        if (
          !order ||
          order.deletedAt ||
          order.doc.published === true ||
          order.doc.checkoutAttemptId !== candidate.id
        ) {
          continue;
        }
        const detail = parseOrder(order.id, order.doc);
        if (items.length === pageSize) {
          hasAnotherOrder = true;
          break;
        }
        items.push(summary(detail));
        lastReturned = candidate.id;
      }

      if (hasAnotherOrder) {
        break;
      }
      if (page.items.length < batchLimit) {
        exhausted = true;
      } else if (lastScanned) {
        cursor = lastScanned;
      }
    }

    let complete = exhausted;
    if (exhausted && includeMigratedAccounts && !hasAnotherOrder) {
      complete = false;
      let migrationCursor = migratedIdSchema.safeParse(input.cursor).success
        ? input.cursor
        : undefined;
      while (scanned < scanLimit && !hasAnotherOrder) {
        const batchLimit = Math.min(50, scanLimit - scanned);
        const page = await transaction.queryDocuments({
          collections: [orderCollection.name],
          where: [
            { field: "migrationShopperKey", value: shopperKey, scalar: true },
            ...(migrationCursor
              ? [{ field: "id", op: "gt" as const, value: migrationCursor, scalar: true }]
              : []),
          ],
          sort: { field: "id", dir: "asc" },
          limit: batchLimit,
        });
        if (!page.items.length) {
          complete = true;
          break;
        }
        for (const candidate of page.items) {
          lastScanned = candidate.id;
          migrationCursor = candidate.id;
          scanned++;
          const order = await transaction.getDocument(orderCollection.name, candidate.id);
          if (!order || order.deletedAt || !isOwnedMigratedOrder(order.id, order.doc, shopperKey)) {
            continue;
          }
          if (items.length === pageSize) {
            hasAnotherOrder = true;
            break;
          }
          items.push(summary(parseOrder(order.id, order.doc)));
          lastReturned = order.id;
        }
        if (!hasAnotherOrder && page.items.length < batchLimit) {
          complete = true;
          break;
        }
      }
    }

    return {
      items,
      nextCursor: hasAnotherOrder
        ? (lastReturned ?? null)
        : complete
          ? null
          : (lastReturned ?? lastScanned ?? null),
    };
  });
}

/** Read one order after rechecking current owner scope in the same transaction. */
export async function getShopperOrder(
  name: string,
  owner: string,
  orderId: string,
  includeMigratedAccounts = false,
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const detail = await ownedOrder(transaction, name, owner, orderId, includeMigratedAccounts);
    if (
      !["processing", "paid", "fulfilled"].includes(detail.status) ||
      !["paid", "no_payment_required"].includes(detail.paymentStatus)
    ) {
      return detail;
    }
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    if (!attempt || attempt.deletedAt) {
      return detail;
    }
    let reservation: ReturnType<typeof readReservation>;
    try {
      reservation = readReservation(attempt.doc);
    } catch {
      return detail;
    }
    if (
      reservation.reservationState !== "consumed" ||
      reservation.paymentStatus !== detail.paymentStatus ||
      reservation.quote.currency !== detail.currency ||
      reservation.quote.payableAmount !== detail.amount
    ) {
      return detail;
    }
    const purchaseNotes = await readProductPurchaseNotes(transaction, reservation.quote.items);
    return purchaseNotes.length ? { ...detail, purchaseNotes } : detail;
  });
}

function parseExportDestination(value: unknown) {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  ) {
    return null;
  }
  const parsed = checkoutDestinationSchema.safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Order personal data is unavailable.", "CONFLICT");
  }
  return parsed.data;
}

function parseExportStreet(value: unknown) {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  ) {
    return null;
  }
  const parsed = checkoutShippingStreetSchema.safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Order personal data is unavailable.", "CONFLICT");
  }
  return parsed.data;
}

/** Export only account-owned order data from an explicit allowlist. */
export async function exportShopperOrder(name: string, owner: string, orderId: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const detail = await ownedOrder(transaction, name, owner, orderId, true);
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (order && isOwnedMigratedOrder(order.id, order.doc, cartId(name, owner))) {
      const email = z.email().max(254).safeParse(order.doc.customerEmail);
      return {
        status: "exported" as const,
        order: {
          ...detail,
          customerEmail: email.success ? email.data : null,
          customerNote: null,
          billingDestination: null,
          shippingDestination: null,
          shippingStreet: null,
        },
      };
    }
    if (!attempt || !order || attempt.doc.shopperKind !== "account") {
      return { status: "unsupported_identity" as const };
    }
    const email = order.doc.customerEmail;
    const parsedEmail = z.email().max(254).safeParse(email);
    const note = storedCheckoutNoteSchema.safeParse(order.doc.customerNote);
    if (!note.success) {
      throw new CmsError("Order personal data is unavailable.", "CONFLICT");
    }
    if (email && !parsedEmail.success) {
      throw new CmsError("Order personal data is unavailable.", "CONFLICT");
    }
    return {
      status: "exported" as const,
      order: {
        ...detail,
        customerEmail: parsedEmail.success ? parsedEmail.data : null,
        customerNote: note.data ?? null,
        billingDestination: parseExportDestination(
          attempt.doc.billingDestination ??
            (attempt.doc.billingCountry ? { country: attempt.doc.billingCountry } : null),
        ),
        shippingDestination: parseExportDestination(
          attempt.doc.shippingDestination ?? attempt.doc.checkoutDestination,
        ),
        shippingStreet: parseExportStreet(attempt.doc.shippingStreet),
      },
    };
  });
}

/** List customer-visible notes only after rechecking the signed shopper owner. */
export async function listShopperOrderNotes(
  name: string,
  owner: string,
  input: { orderId: string; cursor?: string; limit: number },
  includeMigratedAccounts = false,
): Promise<{ items: Array<ShopperOrderNote>; nextCursor: string | null }> {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    await ownedOrder(transaction, name, owner, input.orderId, includeMigratedAccounts);
    return listOwnedCustomerOrderNotes(transaction, input);
  });
}

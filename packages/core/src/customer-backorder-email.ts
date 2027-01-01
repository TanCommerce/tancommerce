import { createHash } from "node:crypto";
import { CmsError, defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import {
  checkoutAttemptCollection,
  customerBackorderDeliveryCollection,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { getCheckoutStorage, readReservation, readStockReservations } from "./checkout-store.ts";
import { applyOrderEmailTemplate } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { loadMailIdentity } from "./mail-identity.ts";

const deliveryContext = systemContext("queue and deliver private customer backorder notices");
const maxAttempts = 10;
const maxDeliveriesPerRun = 25;

const emailItemSchema = z.object({
  productName: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((value) => !/[\r\n]/.test(value)),
  quantity: z.int().positive().safe(),
});

const deliverySchema = z
  .object({
    storeId: z.string().min(1),
    orderId: z.string().min(1),
    orderNumber: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n]/.test(value)),
    recipientEmail: z.email().max(254),
    items: z.array(emailItemSchema).min(1),
    status: z.enum(["queued", "sending", "sent", "failed", "disabled"]),
    attempts: z.int().nonnegative(),
    createdAt: z.int().nonnegative(),
    nextAttemptAt: z.int().nonnegative().optional(),
    leaseUntil: z.int().nonnegative().optional(),
    sentAt: z.int().nonnegative().optional(),
    published: z.literal(false),
  })
  .passthrough();

type StoredDelivery = { id: string; doc: unknown; deletedAt?: unknown };

function eventDocument(value: unknown) {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  return parsed.success ? parsed.data : null;
}

function deliveryId(storeId: string, orderId: string) {
  return `customer-backorder-${createHash("sha256")
    .update(JSON.stringify([storeId, orderId]))
    .digest("hex")}`;
}

function storedRevision(value: unknown) {
  const parsed = z.object({ _revision: z.int().nonnegative() }).passthrough().safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Customer backorder delivery revision is unavailable.", "INTERNAL");
  }
  return parsed.data._revision;
}

/** Queue one private shopper notice from the persisted order and consumed reservation. */
export async function queueCustomerBackorderEmail(
  storeId: string,
  event: Pick<CmsEventEnvelope, "documentId" | "payload">,
  now = Date.now(),
) {
  const orderId = z.string().min(1).max(256).safeParse(event.documentId);
  if (!orderId.success || !eventDocument(event.payload)) {
    return { queued: false };
  }

  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Customer backorder queueing requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    const savedOrder = await transaction.getDocument(orderCollection.name, orderId.data);
    if (
      !savedOrder ||
      savedOrder.deletedAt ||
      savedOrder.doc.published === true ||
      (savedOrder.doc.publishAt !== undefined &&
        savedOrder.doc.publishAt !== null &&
        savedOrder.doc.publishAt !== "")
    ) {
      return { queued: false };
    }

    const orderSchema = z
      .object({
        checkoutAttemptId: z.string().min(1),
        orderNumber: z.string().optional(),
        customerEmail: z.unknown().optional(),
        items: z.array(
          z.object({
            variantId: z.string().min(1),
            quantity: z.int().positive().safe(),
            backorderedQuantity: z.int().nonnegative().safe().optional(),
          }),
        ),
      })
      .passthrough();
    const parsedOrder = orderSchema.safeParse(savedOrder.doc);
    if (!parsedOrder.success || parsedOrder.data.checkoutAttemptId !== orderId.data) {
      return { queued: false };
    }
    const recipient = z.email().max(254).safeParse(parsedOrder.data.customerEmail);
    if (!recipient.success) {
      return { queued: false };
    }

    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId.data);
    if (!attempt || attempt.deletedAt) {
      return { queued: false };
    }
    let reservation: ReturnType<typeof readReservation>;
    try {
      reservation = readReservation(attempt.doc);
    } catch {
      return { queued: false };
    }
    if (
      reservation.reservationState !== "consumed" ||
      !["pending", "paid", "no_payment_required"].includes(reservation.paymentStatus)
    ) {
      return { queued: false };
    }

    const quoteQuantities = new Map<string, number>();
    for (const item of reservation.quote.items) {
      quoteQuantities.set(
        item.variantId,
        (quoteQuantities.get(item.variantId) ?? 0) + item.quantity,
      );
    }
    const orderQuantities = new Map<string, number>();
    const orderBackorders = new Map<string, number>();
    for (const item of parsedOrder.data.items) {
      orderQuantities.set(
        item.variantId,
        (orderQuantities.get(item.variantId) ?? 0) + item.quantity,
      );
      const backorderedQuantity = item.backorderedQuantity ?? 0;
      if (backorderedQuantity > item.quantity) {
        return { queued: false };
      }
      orderBackorders.set(
        item.variantId,
        (orderBackorders.get(item.variantId) ?? 0) + backorderedQuantity,
      );
    }
    if (
      quoteQuantities.size !== orderQuantities.size ||
      [...quoteQuantities].some(
        ([variantId, quantity]) => orderQuantities.get(variantId) !== quantity,
      )
    ) {
      return { queued: false };
    }

    const stockReservations = readStockReservations(reservation);
    if (
      stockReservations.some(
        (item) => (orderBackorders.get(item.variantId) ?? 0) !== item.backorderedQuantity,
      )
    ) {
      return { queued: false };
    }
    const notifying = stockReservations.filter(
      (item) => item.backorders === "notify" && item.backorderedQuantity > 0,
    );
    if (notifying.length === 0) {
      return { queued: false };
    }

    const variantRows = await transaction.getDocuments(
      productVariantCollection.name,
      notifying.map((item) => item.variantId),
    );
    const productIds = variantRows.flatMap(({ doc }) =>
      typeof doc.product === "string" ? [doc.product] : [],
    );
    const products = await transaction.getDocuments(productCollection.name, [
      ...new Set(productIds),
    ]);
    const productById = new Map(
      products
        .filter((row) => !row.deletedAt)
        .map((row) => [
          row.id,
          z
            .string()
            .trim()
            .min(1)
            .max(500)
            .refine((value) => !/[\r\n]/.test(value))
            .safeParse(row.doc.title).data,
        ]),
    );
    const variantById = new Map(
      variantRows.filter((row) => !row.deletedAt).map((row) => [row.id, row.doc]),
    );
    const items = notifying.map(({ variantId, backorderedQuantity }) => {
      const variant = variantById.get(variantId);
      const productId = typeof variant?.product === "string" ? variant.product : undefined;
      const productName = productId ? productById.get(productId) : undefined;
      return { productName: productName ?? "Product", quantity: backorderedQuantity };
    });
    const id = deliveryId(storeId, orderId.data);

    await transaction.lockCollection(customerBackorderDeliveryCollection.name);
    const existing = await transaction.getDocument(customerBackorderDeliveryCollection.name, id);
    if (existing) {
      return { queued: false };
    }
    const safeOrderId = orderId.data.replaceAll(/[\r\n]+/g, " ").slice(0, 200) || "order";
    const orderNumber =
      z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((value) => !/[\r\n]/.test(value))
        .safeParse(parsedOrder.data.orderNumber).data ?? safeOrderId;
    await commitDocument(
      customerBackorderDeliveryCollection.name,
      id,
      {
        storeId,
        orderId: orderId.data,
        orderNumber,
        recipientEmail: recipient.data.trim().toLowerCase(),
        items,
        status: "queued" as const,
        attempts: 0,
        createdAt: now,
        nextAttemptAt: now,
        published: false as const,
      },
      {
        actor: "tancommerce-customer-backorder-email",
        ctx: deliveryContext,
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    return { queued: true };
  });
}

async function claimDelivery(id: string, now: number) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Customer backorder delivery requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(customerBackorderDeliveryCollection.name);
    const record = (await transaction.getDocument(
      customerBackorderDeliveryCollection.name,
      id,
    )) as StoredDelivery | null;
    if (!record || record.deletedAt) {
      return null;
    }
    const parsed = deliverySchema.safeParse(record.doc);
    if (!parsed.success) {
      return null;
    }
    const delivery = parsed.data;
    if (
      (delivery.status === "queued" && (delivery.nextAttemptAt ?? 0) > now) ||
      (delivery.status === "sending" && (delivery.leaseUntil ?? 0) > now) ||
      delivery.status === "sent" ||
      delivery.status === "failed" ||
      delivery.status === "disabled"
    ) {
      return null;
    }
    if (delivery.attempts >= maxAttempts) {
      const failed = { ...delivery, status: "failed" as const };
      delete failed.leaseUntil;
      delete failed.nextAttemptAt;
      await commitDocument(customerBackorderDeliveryCollection.name, id, failed, {
        actor: "tancommerce-customer-backorder-email",
        ctx: deliveryContext,
        expectedRevision: storedRevision(record.doc),
        expectedPendingVersion: 0,
      });
      return null;
    }
    const claimed = {
      ...delivery,
      status: "sending" as const,
      attempts: delivery.attempts + 1,
      leaseUntil: now + 60_000,
    };
    delete claimed.nextAttemptAt;
    await commitDocument(customerBackorderDeliveryCollection.name, id, claimed, {
      actor: "tancommerce-customer-backorder-email",
      ctx: deliveryContext,
      expectedRevision: storedRevision(record.doc),
      expectedPendingVersion: 0,
    });
    return { ...claimed, id };
  });
}

async function finishDelivery(id: string, now: number, outcome: "sent" | "disabled" | "retry") {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Customer backorder delivery requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(customerBackorderDeliveryCollection.name);
    const record = (await transaction.getDocument(
      customerBackorderDeliveryCollection.name,
      id,
    )) as StoredDelivery | null;
    if (!record || record.deletedAt) {
      return "skipped" as const;
    }
    const parsed = deliverySchema.safeParse(record.doc);
    if (!parsed.success || parsed.data.status !== "sending") {
      return "skipped" as const;
    }
    const exhausted = parsed.data.attempts >= maxAttempts;
    const backoff = Math.min(60 * 60_000, 1000 * 2 ** Math.min(parsed.data.attempts, 12));
    const status =
      outcome === "disabled"
        ? "disabled"
        : outcome === "retry"
          ? exhausted
            ? "failed"
            : "queued"
          : "sent";
    const updated = {
      ...parsed.data,
      status,
      ...(status === "queued" ? { nextAttemptAt: now + backoff } : null),
      ...(status === "sent" ? { sentAt: now } : null),
      ...(status === "disabled" ? { disabledAt: now } : null),
    };
    delete (updated as Partial<typeof updated>).leaseUntil;
    if (status !== "queued") {
      delete (updated as Partial<typeof updated>).nextAttemptAt;
    }
    await commitDocument(customerBackorderDeliveryCollection.name, id, updated, {
      actor: "tancommerce-customer-backorder-email",
      ctx: deliveryContext,
      expectedRevision: storedRevision(record.doc),
      expectedPendingVersion: 0,
    });
    return status;
  });
}

async function dueDeliveryIds(now: number) {
  const storage = await getCheckoutStorage();
  const ids = new Set<string>();
  for (const status of ["queued", "sending"] as const) {
    let offset = 0;
    while (true) {
      const page = await storage.queryDocuments({
        collections: [customerBackorderDeliveryCollection.name],
        where: [{ field: "status", value: status, scalar: true }],
        sort: { field: "id", dir: "asc" },
        limit: 500,
        offset,
      });
      for (const row of page.items) {
        const parsed = deliverySchema.safeParse(row.doc);
        if (
          parsed.success &&
          (status === "sending"
            ? (parsed.data.leaseUntil ?? 0) <= now
            : (parsed.data.nextAttemptAt ?? 0) <= now)
        ) {
          ids.add(row.id);
          if (ids.size >= maxDeliveriesPerRun) {
            return [...ids];
          }
        }
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) {
        break;
      }
    }
  }
  return [...ids];
}

/** Deliver due shopper notices with durable retries and a stable adapter key. */
export async function processDueCustomerBackorderEmails(now = Date.now()) {
  const result = { sent: 0, retried: 0, failed: 0, skipped: 0, disabled: 0, unsupported: false };
  const settings = await loadMailIdentity();
  const disabled = !settings.notifications.customerBackorder;
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter && !disabled) {
    result.unsupported = true;
    return result;
  }
  for (const id of await dueDeliveryIds(now)) {
    const delivery = await claimDelivery(id, now);
    if (!delivery) {
      result.skipped += 1;
      continue;
    }
    const parsed = deliverySchema.safeParse(delivery);
    if (!parsed.success) {
      result.skipped += 1;
      continue;
    }
    if (disabled) {
      if ((await finishDelivery(id, now, "disabled")) === "disabled") {
        result.disabled += 1;
      } else {
        result.skipped += 1;
      }
      continue;
    }
    if (adapter === noopMailAdapter) {
      result.unsupported = true;
      result.skipped += 1;
      continue;
    }
    const message = [
      `Some items in order ${parsed.data.orderNumber} are on backorder:`,
      "",
      ...parsed.data.items.map(({ quantity, productName }) => `- ${quantity} × ${productName}`),
      "",
      "These quantities are recorded as backordered. This notice does not provide an estimated dispatch date.",
    ].join("\n");
    try {
      await adapter.send({
        to: parsed.data.recipientEmail,
        ...applyOrderEmailTemplate({
          defaultSubject: `Backorder update for order ${parsed.data.orderNumber}`,
          orderNumber: parsed.data.orderNumber,
          template: settings.templates.customerBackorder,
          text: message,
        }),
        idempotencyKey: `tancommerce-customer-backorder-${id}`,
      });
      if ((await finishDelivery(id, now, "sent")) === "sent") {
        result.sent += 1;
      } else {
        result.skipped += 1;
      }
    } catch {
      const finished = await finishDelivery(id, now, "retry");
      if (finished === "queued") {
        result.retried += 1;
      } else if (finished === "failed") {
        result.failed += 1;
      } else {
        result.skipped += 1;
      }
    }
  }
  return result;
}

/** Attach to the native CMS order-created event and scheduled event dispatcher. */
export function customerBackorderEmailEventHandlers(
  storeId: string,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.customer-backorder-order-created-${suffix}`,
      on: "document.created",
      collection: orderCollection.name,
      maxAttempts,
      async run({ event }) {
        await queueCustomerBackorderEmail(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.customer-backorder-delivery-${suffix}`,
      on: "cron",
      schedule: "*/5 * * * *",
      maxAttempts,
      async run() {
        await processDueCustomerBackorderEmails();
      },
    }),
  ];
}

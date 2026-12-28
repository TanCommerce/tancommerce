import { createHash } from "node:crypto";
import { CmsError, defineEventHandler, defineOp } from "@tanstack/cms-core";
import type { CmsEventEnvelope, CmsOpContext, EventHandlerDefinition } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import {
  productCollection,
  productVariantCollection,
  orderCollection,
  checkoutAttemptCollection,
  stockAlertDeliveryCollection,
  storeSettingsCollection,
} from "./collections/index.ts";
import { getCheckoutStorage, readReservation, readStockReservations } from "./checkout-store.ts";
import { getMailAdapter, noopMailAdapter, sendMail } from "./mail.ts";
import {
  loadStoreStockAlertSettings,
  resolveLowStockThreshold,
  storeStockAlertSettingsFromRecord,
} from "./stock-alert-settings.ts";
import {
  stockAlertSettingsSchema,
  STORE_STOCK_ALERT_SETTING_ID,
  STORE_STOCK_ALERT_SETTING_KEY,
} from "./stock-alert-schema.ts";

type AlertStatus = "queued" | "sending" | "sent" | "failed";
const maxAlertsPerRun = 25;

const readInput = z.strictObject({});
const saveInput = stockAlertSettingsSchema.extend({ expectedRevision: z.int().nonnegative() });
const writeContext = systemContext("save authorized private stock alert settings");
const alertContext = systemContext("queue and deliver private stock alerts");
const alertSchema = z
  .object({
    storeId: z.string().min(1),
    variantId: z.string().optional(),
    stockProductId: z.string().optional(),
    productName: z.string().min(1),
    sku: z.string().optional(),
    kind: z.enum(["low_stock", "no_stock", "backorder"]).default("low_stock"),
    orderId: z.string().optional(),
    orderNumber: z.string().optional(),
    inventory: z.int().nonnegative().safe().optional(),
    threshold: z.int().nonnegative().safe().optional(),
    backorderedQuantity: z.int().nonnegative().safe().optional(),
    recipients: z.array(z.email().max(254)).min(1).max(10),
    status: z.enum(["queued", "sending", "sent", "failed"]),
    attempts: z.int().nonnegative(),
    createdAt: z.number().int().nonnegative(),
    nextAttemptAt: z.number().int().nonnegative().optional(),
    leaseUntil: z.number().int().nonnegative().optional(),
    sentAt: z.number().int().nonnegative().optional(),
    published: z.literal(false),
  })
  .superRefine((alert, context) => {
    if (!alert.variantId && !alert.stockProductId) {
      context.addIssue({ code: "custom", message: "Stock notices require a stock owner." });
    }
    if (alert.kind === "backorder") {
      if (!alert.orderId || !alert.backorderedQuantity) {
        context.addIssue({
          code: "custom",
          message: "Backorder notices require an order and quantity.",
        });
      }
    } else if (alert.inventory === undefined || alert.threshold === undefined) {
      context.addIssue({
        code: "custom",
        message: "Inventory notices require a quantity and threshold.",
      });
    }
  });

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Stock alert settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function stockAlertSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetStockAlertSettings",
      method: "GET",
      access: "public",
      description: "Read private merchant stock alert settings as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const settings = await loadStoreStockAlertSettings();
        return { ...settings, mailConfigured: getMailAdapter() !== noopMailAdapter };
      },
    }),
    defineOp({
      name: "tancommerceSaveStockAlertSettings",
      method: "POST",
      access: "public",
      description: "Save private merchant low-stock alert settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Stock alert settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Stock alert settings require collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_STOCK_ALERT_SETTING_ID,
          );
          const currentSettings = storeStockAlertSettingsFromRecord(current);
          if (currentSettings.revision !== input.expectedRevision) {
            throw new CmsError("Stock alert settings changed. Reload and try again.", "CONFLICT");
          }
          const { expectedRevision: _expectedRevision, ...settings } = input;
          try {
            await commitDocument(
              storeSettingsCollection.name,
              STORE_STOCK_ALERT_SETTING_ID,
              {
                key: STORE_STOCK_ALERT_SETTING_KEY,
                valueJson: JSON.stringify({
                  ...settings,
                  recipients: settings.recipients.map((email) => email.trim().toLowerCase()),
                }),
                published: false,
              },
              {
                actor,
                expectedRevision: currentSettings.revision,
                expectedPendingVersion: 0,
                ctx: writeContext,
              },
            );
          } catch {
            throw new CmsError("Stock alert settings could not be saved safely.", "CONFLICT");
          }
          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_STOCK_ALERT_SETTING_ID,
          );
          return {
            ...storeStockAlertSettingsFromRecord(saved),
            mailConfigured: getMailAdapter() !== noopMailAdapter,
          };
        });
      },
    }),
  ] as const;
}

function eventDocument(value: unknown) {
  const parsed = z.object({}).passthrough().safeParse(value);
  return parsed.success ? parsed.data : null;
}

function storedRevision(value: unknown) {
  const parsed = z.object({ _revision: z.int().nonnegative() }).passthrough().safeParse(value);
  if (!parsed.success) {
    throw new CmsError("Stock alert queue revision is unavailable.", "INTERNAL");
  }
  return parsed.data._revision;
}

function alertId(
  storeId: string,
  variantId: string,
  eventId: string,
  kind: "low_stock" | "no_stock" | "backorder",
) {
  return `stock-alert-${createHash("sha256")
    .update(
      JSON.stringify([
        storeId,
        variantId,
        eventId,
        kind === "low_stock" ? "low" : kind === "no_stock" ? "no_stock" : "backorder",
      ]),
    )
    .digest("hex")}`;
}

/** Queue one private merchant notice when tracked quantity crosses a configured stock threshold. */
export async function queueStockAlert(storeId: string, event: CmsEventEnvelope, now = Date.now()) {
  const previous = eventDocument(event.previous);
  const current = eventDocument(event.payload);
  const variantId = z.string().min(1).safeParse(event.documentId);
  if (!previous || !current || !variantId.success) {
    return { queued: false };
  }
  const state = z
    .object({
      product: z.string().min(1),
      trackInventory: z.boolean(),
      lowStockAmountOverrideEnabled: z.unknown().optional(),
      lowStockAmount: z.unknown().optional(),
      inventory: z.int().nonnegative().safe(),
      published: z.boolean().optional(),
      isActive: z.boolean().optional(),
      sku: z.string().optional(),
      _revision: z.int().positive().optional(),
    })
    .passthrough();
  const before = state.safeParse(previous);
  const after = state.safeParse(current);
  if (
    !before.success ||
    !after.success ||
    !before.data.trackInventory ||
    !after.data.trackInventory ||
    after.data.stockSource === "product" ||
    after.data.isActive === false
  ) {
    return { queued: false };
  }
  const settings = await loadStoreStockAlertSettings();
  const storage = await getCheckoutStorage();
  const product = await storage.getDocument(productCollection.name, after.data.product);
  if (!product || product.deletedAt) {
    return { queued: false };
  }
  const noStock =
    settings.noStockEnabled &&
    before.data.inventory > settings.outOfStockThreshold &&
    after.data.inventory <= settings.outOfStockThreshold;
  let lowStockThreshold = settings.lowStockThreshold;
  if (settings.enabled && after.data.inventory > settings.outOfStockThreshold) {
    lowStockThreshold = resolveLowStockThreshold(
      after.data,
      product.doc,
      settings.lowStockThreshold,
    );
  }
  const kind: "low_stock" | "no_stock" | null = noStock
    ? "no_stock"
    : settings.enabled &&
        after.data.inventory > settings.outOfStockThreshold &&
        before.data.inventory > lowStockThreshold &&
        after.data.inventory <= lowStockThreshold
      ? "low_stock"
      : null;
  if (!kind || settings.recipients.length === 0) {
    return { queued: false };
  }
  const productTitle = z.string().min(1).safeParse(product.doc.title).data ?? after.data.product;
  const threshold = kind === "no_stock" ? settings.outOfStockThreshold : lowStockThreshold;
  const id = alertId(storeId, variantId.data, event.id, kind);
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock alert queueing requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(stockAlertDeliveryCollection.name);
    const existing = await transaction.getDocument(stockAlertDeliveryCollection.name, id);
    if (existing && !existing.deletedAt) {
      return { queued: false };
    }
    await commitDocument(
      stockAlertDeliveryCollection.name,
      id,
      {
        storeId,
        variantId: variantId.data,
        productName: productTitle,
        ...(after.data.sku ? { sku: after.data.sku } : null),
        kind,
        inventory: after.data.inventory,
        threshold,
        recipients: settings.recipients,
        status: "queued" as const,
        attempts: 0,
        createdAt: now,
        nextAttemptAt: now,
        published: false as const,
      },
      {
        actor: "tancommerce-stock-alert",
        ctx: alertContext,
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    return { queued: true };
  });
}

async function queueSharedStockAlert(storeId: string, event: CmsEventEnvelope, now = Date.now()) {
  const previous = eventDocument(event.previous);
  const current = eventDocument(event.payload);
  const productId = z.string().min(1).safeParse(event.documentId);
  const before = z.int().nonnegative().safe().safeParse(previous?.sharedStockQuantity);
  const after = z.int().nonnegative().safe().safeParse(current?.sharedStockQuantity);
  if (
    !productId.success ||
    !before.success ||
    !after.success ||
    previous?.sharedStockEnabled !== true ||
    current?.sharedStockEnabled !== true ||
    current.productType !== "variable" ||
    current.published !== true
  ) {
    return { queued: false };
  }
  const settings = await loadStoreStockAlertSettings();
  if (!settings.recipients.length) {
    return { queued: false };
  }
  const low = resolveLowStockThreshold({}, current, settings.lowStockThreshold);
  const kind =
    settings.noStockEnabled &&
    before.data > settings.outOfStockThreshold &&
    after.data <= settings.outOfStockThreshold
      ? "no_stock"
      : settings.enabled &&
          after.data > settings.outOfStockThreshold &&
          before.data > low &&
          after.data <= low
        ? "low_stock"
        : null;
  if (!kind) {
    return { queued: false };
  }
  const storage = await getCheckoutStorage();
  const id = alertId(storeId, "product:" + productId.data, event.id, kind);
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock alert queueing requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(stockAlertDeliveryCollection.name);
    const existing = await transaction.getDocument(stockAlertDeliveryCollection.name, id);
    if (existing && !existing.deletedAt) {
      return { queued: false };
    }
    await commitDocument(
      stockAlertDeliveryCollection.name,
      id,
      {
        storeId,
        stockProductId: productId.data,
        productName: z.string().min(1).catch(productId.data).parse(current.title),
        kind,
        inventory: after.data,
        threshold: kind === "no_stock" ? settings.outOfStockThreshold : low,
        recipients: settings.recipients,
        status: "queued",
        attempts: 0,
        createdAt: now,
        nextAttemptAt: now,
        published: false,
      },
      {
        actor: "tancommerce-stock-alert",
        ctx: alertContext,
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    return { queued: true };
  });
}

/** Queue one private merchant notice per managed variant backordered by an order. */
export async function queueBackorderStockAlerts(
  storeId: string,
  event: Pick<CmsEventEnvelope, "documentId" | "payload">,
  now = Date.now(),
) {
  const orderId = z.string().min(1).safeParse(event.documentId);
  if (!orderId.success || !eventDocument(event.payload)) {
    return { queued: 0 };
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock alert queueing requires collection locks.", "NOT_CONFIGURED");
    }
    const savedOrder = await transaction.getDocument(orderCollection.name, orderId.data);
    if (!savedOrder || savedOrder.deletedAt) {
      return { queued: 0 };
    }
    const parsed = z
      .object({
        checkoutAttemptId: z.string().min(1),
        orderNumber: z.string().optional(),
        items: z.array(
          z
            .object({
              variantId: z.string().min(1),
              quantity: z.int().positive().safe(),
              backorderedQuantity: z.int().nonnegative().safe().optional(),
            })
            .passthrough(),
        ),
      })
      .passthrough()
      .safeParse(savedOrder.doc);
    if (!parsed.success || parsed.data.checkoutAttemptId !== orderId.data) {
      return { queued: 0 };
    }
    const backorders = new Map<string, number>();
    for (const item of parsed.data.items) {
      const quantity = item.backorderedQuantity ?? 0;
      if (quantity > item.quantity) {
        return { queued: 0 };
      }
      if (quantity > 0) {
        backorders.set(item.variantId, (backorders.get(item.variantId) ?? 0) + quantity);
      }
    }
    if (backorders.size === 0) {
      return { queued: 0 };
    }
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId.data);
    if (!attempt || attempt.deletedAt) {
      return { queued: 0 };
    }
    const reservation = readReservation(attempt.doc);
    if (
      reservation.reservationState !== "consumed" ||
      !["pending", "paid", "no_payment_required"].includes(reservation.paymentStatus)
    ) {
      return { queued: 0 };
    }
    const allowedBackorders = new Map(
      readStockReservations(reservation).map((item) => [item.variantId, item.backorders]),
    );
    if (
      [...backorders.keys()].some((variantId) => {
        const policy = allowedBackorders.get(variantId);
        return policy !== "notify" && policy !== "allow";
      })
    ) {
      return { queued: 0 };
    }
    const settings = await loadStoreStockAlertSettings(transaction);
    if (!settings.backorderEnabled || settings.recipients.length === 0) {
      return { queued: 0 };
    }
    const variantRows = await transaction.getDocuments(productVariantCollection.name, [
      ...backorders.keys(),
    ]);
    const productIds = variantRows.flatMap(({ doc }) =>
      typeof doc.product === "string" ? [doc.product] : [],
    );
    const products = await transaction.getDocuments(productCollection.name, [
      ...new Set(productIds),
    ]);
    const productById = new Map(
      products.filter((row) => !row.deletedAt).map((row) => [row.id, row.doc]),
    );
    const variantById = new Map(
      variantRows.filter((row) => !row.deletedAt).map((row) => [row.id, row.doc]),
    );
    const rows = [...backorders].map(([variantId, backorderedQuantity]) => {
      const variant = variantById.get(variantId);
      const productId = typeof variant?.product === "string" ? variant.product : undefined;
      const product = productId ? productById.get(productId) : undefined;
      const productName = z.string().trim().min(1).safeParse(product?.title).data ?? variantId;
      const sku = z.string().trim().min(1).safeParse(variant?.sku).data;
      return {
        id: alertId(storeId, variantId, orderId.data, "backorder"),
        variantId,
        productName,
        ...(sku ? { sku } : null),
        backorderedQuantity,
      };
    });
    await transaction.lockCollection(stockAlertDeliveryCollection.name);
    let queued = 0;
    for (const row of rows) {
      const existing = await transaction.getDocument(stockAlertDeliveryCollection.name, row.id);
      if (existing && !existing.deletedAt) {
        continue;
      }
      await commitDocument(
        stockAlertDeliveryCollection.name,
        row.id,
        {
          storeId,
          variantId: row.variantId,
          productName: row.productName,
          ...(row.sku ? { sku: row.sku } : null),
          kind: "backorder" as const,
          orderId: orderId.data,
          orderNumber:
            z.string().trim().min(1).max(200).safeParse(parsed.data.orderNumber).data ??
            orderId.data,
          backorderedQuantity: row.backorderedQuantity,
          recipients: settings.recipients,
          status: "queued" as const,
          attempts: 0,
          createdAt: now,
          nextAttemptAt: now,
          published: false as const,
        },
        {
          actor: "tancommerce-stock-alert",
          ctx: alertContext,
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
      queued += 1;
    }
    return { queued };
  });
}

type StoredAlert = { id: string; doc: unknown; deletedAt?: unknown };

async function claimAlert(id: string, now: number) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock alert delivery requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(stockAlertDeliveryCollection.name);
    const record = (await transaction.getDocument(
      stockAlertDeliveryCollection.name,
      id,
    )) as StoredAlert | null;
    if (!record || record.deletedAt) {
      return null;
    }
    const parsed = alertSchema.safeParse(record.doc);
    if (!parsed.success) {
      return null;
    }
    const alert = parsed.data;
    if (
      (alert.status === "queued" && (alert.nextAttemptAt ?? 0) > now) ||
      (alert.status === "sending" && (alert.leaseUntil ?? 0) > now) ||
      alert.status === "sent" ||
      alert.status === "failed"
    ) {
      return null;
    }
    if (alert.attempts >= 10) {
      const failed = { ...alert, status: "failed" as const };
      delete failed.leaseUntil;
      delete failed.nextAttemptAt;
      await commitDocument(stockAlertDeliveryCollection.name, id, failed, {
        actor: "tancommerce-stock-alert",
        ctx: alertContext,
        expectedRevision: storedRevision(record.doc),
        expectedPendingVersion: 0,
      });
      return null;
    }
    const claimed = {
      ...alert,
      status: "sending" as const,
      attempts: alert.attempts + 1,
      leaseUntil: now + 60_000,
    };
    await commitDocument(stockAlertDeliveryCollection.name, id, claimed, {
      actor: "tancommerce-stock-alert",
      ctx: alertContext,
      expectedRevision: storedRevision(record.doc),
      expectedPendingVersion: 0,
    });
    return { ...claimed, id };
  });
}

async function finishAlert(id: string, status: AlertStatus, now: number, retry = false) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock alert delivery requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(stockAlertDeliveryCollection.name);
    const record = (await transaction.getDocument(
      stockAlertDeliveryCollection.name,
      id,
    )) as StoredAlert | null;
    if (!record || record.deletedAt) {
      return "skipped" as const;
    }
    const parsed = alertSchema.safeParse(record.doc);
    let revision: number;
    try {
      revision = storedRevision(record.doc);
    } catch {
      return;
    }
    if (!parsed.success || parsed.data.status !== "sending") {
      return "skipped" as const;
    }
    const exhausted = parsed.data.attempts >= 10;
    const backoff = Math.min(60 * 60_000, 1000 * 2 ** Math.min(parsed.data.attempts, 12));
    const nextStatus = retry ? (exhausted ? "failed" : "queued") : status;
    const updated = {
      ...parsed.data,
      status: nextStatus,
      ...(nextStatus === "queued" ? { nextAttemptAt: now + backoff } : null),
      ...(nextStatus === "sent" ? { sentAt: now } : null),
    };
    delete (updated as Partial<typeof updated>).leaseUntil;
    if (nextStatus !== "queued") {
      delete (updated as Partial<typeof updated>).nextAttemptAt;
    }
    await commitDocument(stockAlertDeliveryCollection.name, id, updated, {
      actor: "tancommerce-stock-alert",
      ctx: alertContext,
      expectedRevision: revision,
      expectedPendingVersion: 0,
    });
    return nextStatus;
  });
}

async function dueAlertIds(now: number) {
  const storage = await getCheckoutStorage();
  const ids = new Set<string>();
  for (const status of ["queued", "sending"] as const) {
    let offset = 0;
    while (true) {
      const page = await storage.queryDocuments({
        collections: [stockAlertDeliveryCollection.name],
        where: [{ field: "status", value: status, scalar: true }],
        sort: { field: "id", dir: "asc" },
        limit: 500,
        offset,
      });
      for (const row of page.items) {
        const parsed = alertSchema.safeParse(row.doc);
        if (
          parsed.success &&
          (status === "sending"
            ? (parsed.data.leaseUntil ?? 0) <= now
            : (parsed.data.nextAttemptAt ?? 0) <= now)
        ) {
          ids.add(row.id);
          if (ids.size >= maxAlertsPerRun) {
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

export async function processDueStockAlerts(now = Date.now()) {
  const result = { sent: 0, retried: 0, failed: 0, skipped: 0, unsupported: false };
  if (getMailAdapter() === noopMailAdapter) {
    result.unsupported = true;
    return result;
  }
  for (const id of await dueAlertIds(now)) {
    const alert = await claimAlert(id, now);
    if (!alert) {
      result.skipped += 1;
      continue;
    }
    const parsed = alertSchema.safeParse(alert);
    if (!parsed.success) {
      result.skipped += 1;
      continue;
    }
    try {
      const item = parsed.data;
      const subject =
        item.kind === "no_stock"
          ? `Out-of-stock threshold reached: ${item.productName}`
          : item.kind === "backorder"
            ? `Backorder: ${item.productName}`
            : `Low stock: ${item.productName}`;
      const text =
        item.kind === "backorder"
          ? `Order ${item.orderNumber ?? item.orderId} has ${item.backorderedQuantity} backordered item(s) of ${item.productName}${item.sku ? ` (${item.sku})` : ""}.`
          : item.kind === "no_stock"
            ? `${item.productName}${item.sku ? ` (${item.sku})` : ""} has reached the configured out-of-stock threshold of ${item.threshold}. Current tracked quantity: ${item.inventory}.`
            : `${item.productName}${item.sku ? ` (${item.sku})` : ""} has ${item.inventory} item(s) remaining, at or below the configured low-stock threshold of ${item.threshold}.`;
      await sendMail({
        to: item.recipients,
        subject,
        text,
        idempotencyKey: `tancommerce-stock-alert-${id}`,
      });
      if ((await finishAlert(id, "sent", now)) === "sent") {
        result.sent += 1;
      } else {
        result.skipped += 1;
      }
    } catch {
      const finished = await finishAlert(id, "queued", now, true);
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

function changedStockFields(event: CmsEventEnvelope) {
  const changed = z.array(z.string()).safeParse(event.changedFields).data;
  return (
    !changed ||
    changed.some((field) =>
      ["inventory", "trackInventory", "isActive", "published"].includes(field),
    )
  );
}

export function stockAlertEventHandlers(storeId: string): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.stock-alert-shared-${suffix}`,
      on: "document.updated",
      collection: productCollection.name,
      maxAttempts: 10,
      async run({ event }) {
        await queueSharedStockAlert(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.stock-alert-low-${suffix}`,
      on: "document.updated",
      collection: productVariantCollection.name,
      where: changedStockFields,
      maxAttempts: 10,
      async run({ event }) {
        await queueStockAlert(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.stock-alert-backorder-${suffix}`,
      on: "document.created",
      collection: orderCollection.name,
      maxAttempts: 10,
      async run({ event }) {
        await queueBackorderStockAlerts(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.stock-alert-delivery-${suffix}`,
      on: "cron",
      schedule: "*/5 * * * *",
      maxAttempts: 10,
      async run() {
        await processDueStockAlerts();
      },
    }),
  ];
}

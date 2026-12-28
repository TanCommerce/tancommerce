import { createHash, randomBytes } from "node:crypto";
import { CmsError, defineEventHandler, getCmsConfig } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition, ReadResult } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  productCollection,
  productStockNotificationCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import type { ProductStockNotificationOptions } from "./types.ts";

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
type StockStatus =
  | "pending_confirmation"
  | "confirmation_sent"
  | "active"
  | "queued"
  | "sending"
  | "sent"
  | "unsubscribed"
  | "failed";
type StockNotification = {
  storeId: string;
  variantId: string;
  email: string;
  token: string;
  status: StockStatus;
  attempts: number;
  createdAt: number;
  confirmedAt?: number;
  confirmationSentAt?: number;
  sentAt?: number;
  nextAttemptAt?: number;
  leaseUntil?: number;
  stockTransitionAt?: number;
  deliveryKind?: "confirmation" | "restock";
  published: false;
};
type StoredStockNotification = { id: string; doc: unknown; deletedAt?: unknown };

const notificationSchema = z.object({
  storeId: z.string().min(1),
  variantId: z.string().min(1),
  email: z.email().max(254),
  token: z.string().min(40).max(100),
  status: z.enum([
    "pending_confirmation",
    "confirmation_sent",
    "active",
    "queued",
    "sending",
    "sent",
    "unsubscribed",
    "failed",
  ] as const),
  attempts: z.int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  confirmedAt: z.number().int().nonnegative().optional(),
  confirmationSentAt: z.number().int().nonnegative().optional(),
  sentAt: z.number().int().nonnegative().optional(),
  nextAttemptAt: z.number().int().nonnegative().optional(),
  leaseUntil: z.number().int().nonnegative().optional(),
  stockTransitionAt: z.number().int().nonnegative().optional(),
  deliveryKind: z.enum(["confirmation", "restock"] as const).optional(),
});
const privateContext = systemContext("manage private customer stock notifications");

function revisionOf(record: { doc: unknown } | null) {
  const parsed = z
    .object({ _revision: z.int().nonnegative().optional() })
    .passthrough()
    .safeParse(record?.doc);
  return parsed.success ? (parsed.data._revision ?? 0) : 0;
}

function normalizedEmail(value: string) {
  return z.email().max(254).parse(value.trim()).toLowerCase();
}

function notificationId(storeId: string, variantId: string, email: string) {
  return `stock-notification-${createHash("sha256")
    .update(JSON.stringify([storeId, variantId, email]))
    .digest("hex")}`;
}

function stockIsAvailable(value: unknown) {
  const doc = z
    .object({
      published: z.unknown().optional(),
      isActive: z.unknown().optional(),
      trackInventory: z.unknown().optional(),
      inventory: z.unknown().optional(),
      stockStatus: z.unknown().optional(),
    })
    .passthrough()
    .safeParse(value).data;
  if (!doc || doc.published !== true || doc.isActive === false) {
    return false;
  }
  if (doc.trackInventory === false) {
    return doc.stockStatus !== "out_of_stock";
  }
  const quantity = z.int().nonnegative().safeParse(doc.inventory);
  return quantity.success && quantity.data > 0;
}

function ownedStockIsAvailable(variant: ReadResult["doc"], product: ReadResult["doc"]) {
  if (variant.stockSource !== "product") {
    return stockIsAvailable(variant);
  }
  const quantity = z.int().nonnegative().safe().safeParse(product.sharedStockQuantity);
  return (
    variant.published === true &&
    variant.isActive !== false &&
    product.productType === "variable" &&
    product.sharedStockEnabled === true &&
    quantity.success &&
    quantity.data > 0
  );
}

function isSecureTokenUrl(value: string, token: string) {
  try {
    const url = new URL(value);
    const localHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    return (
      (url.protocol === "https:" || localHttp) &&
      !url.username &&
      !url.password &&
      url.hash === `#${token}`
    );
  } catch {
    return false;
  }
}

async function writeNotification(
  transaction: Transaction,
  id: string,
  existing: StoredStockNotification | null,
  doc: StockNotification,
) {
  const normalized = { ...doc };
  for (const key of [
    "confirmedAt",
    "confirmationSentAt",
    "sentAt",
    "nextAttemptAt",
    "leaseUntil",
    "stockTransitionAt",
    "deliveryKind",
  ] as const) {
    if (normalized[key] === undefined) {
      delete normalized[key];
    }
  }
  await commitDocument(productStockNotificationCollection.name, id, normalized, {
    actor: "tancommerce-stock-notification",
    ctx: privateContext,
    expectedRevision: revisionOf(existing),
    expectedPendingVersion: 0,
  });
}

async function variantIsAvailable(transaction: Pick<StorageOps, "getDocument">, variantId: string) {
  const variant = await transaction.getDocument(productVariantCollection.name, variantId);
  if (!variant || variant.deletedAt) {
    return false;
  }
  const productId = z.string().min(1).safeParse(variant.doc.product);
  if (!productId.success) {
    return false;
  }
  const product = await transaction.getDocument(productCollection.name, productId.data);
  return Boolean(
    product &&
    !product.deletedAt &&
    product.doc.published === true &&
    ownedStockIsAvailable(variant.doc, product.doc),
  );
}

/** Create a private, double-opt-in request for an item that is currently unavailable. */
export async function requestProductStockNotification(
  storeId: string,
  variantId: string,
  rawEmail: string,
  request: Request,
  options: ProductStockNotificationOptions,
  now = Date.now(),
) {
  const email = normalizedEmail(rawEmail);
  const emailDigest = createHash("sha256").update(email).digest("hex");
  if (!(await options.admit({ request, storeId, variantId, emailDigest }))) {
    throw new CmsError("The notification request could not be accepted.", "FORBIDDEN");
  }
  if (getMailAdapter() === noopMailAdapter) {
    throw new CmsError(
      "Stock notifications require a configured host mail adapter.",
      "NOT_CONFIGURED",
    );
  }
  const storage = await getCheckoutStorage();
  if (
    storage.readOnly ||
    storage.transactionMode === "batch" ||
    storage.transactionMode === "composite"
  ) {
    throw new CmsError("Stock notifications require writable atomic storage.", "NOT_CONFIGURED");
  }
  const result = await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock notifications require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productStockNotificationCollection.name);
    const variant = await transaction.getDocument(productVariantCollection.name, variantId);
    if (!variant || variant.deletedAt) {
      return { status: "unavailable" as const };
    }
    const productId = z.string().min(1).safeParse(variant.doc.product);
    const product = productId.success
      ? await transaction.getDocument(productCollection.name, productId.data)
      : null;
    if (
      !product ||
      product.deletedAt ||
      product.doc.published !== true ||
      ownedStockIsAvailable(variant.doc, product.doc)
    ) {
      return { status: "unavailable" as const };
    }
    const id = notificationId(storeId, variantId, email);
    const existing = await transaction.getDocument(productStockNotificationCollection.name, id);
    if (existing && !existing.deletedAt) {
      const current = notificationSchema.safeParse(existing.doc);
      if (current.success && !["unsubscribed", "failed"].includes(current.data.status)) {
        return { status: "accepted" as const };
      }
    }
    const token = randomBytes(32).toString("base64url");
    await writeNotification(transaction, id, existing, {
      storeId,
      variantId,
      email,
      token,
      status: "pending_confirmation",
      attempts: 0,
      createdAt: now,
      published: false,
    });
    return { status: "accepted" as const };
  });
  return result;
}

async function findByToken(
  transaction: Pick<StorageOps, "queryDocuments">,
  storeId: string,
  token: string,
) {
  const page = await transaction.queryDocuments({
    collections: [productStockNotificationCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "token", value: token, scalar: true },
    ],
    limit: 2,
  });
  return page.items.length === 1 ? page.items[0] : null;
}

/** Confirm the email address or unsubscribe using the private link delivered to that address. */
export async function actOnProductStockNotification(
  storeId: string,
  token: string,
  action: "confirm" | "unsubscribe",
  now = Date.now(),
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Stock notification changes require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productStockNotificationCollection.name);
    const record = await findByToken(transaction, storeId, token);
    if (!record || record.deletedAt) {
      return { status: "unavailable" as const };
    }
    const parsed = notificationSchema.safeParse(record.doc);
    if (!parsed.success || parsed.data.storeId !== storeId) {
      return { status: "unavailable" as const };
    }
    const current = parsed.data;
    if (action === "unsubscribe") {
      if (current.status === "unsubscribed") {
        return { status: "unsubscribed" as const };
      }
      await writeNotification(transaction, record.id, record, {
        ...current,
        status: "unsubscribed",
        attempts: 0,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
        deliveryKind: undefined,
        published: false,
      });
      return { status: "unsubscribed" as const };
    }
    if (current.status === "confirmation_sent") {
      const available = await variantIsAvailable(transaction, current.variantId);
      await writeNotification(transaction, record.id, record, {
        ...current,
        status: available ? "queued" : "active",
        confirmedAt: now,
        attempts: 0,
        ...(available ? { nextAttemptAt: now, stockTransitionAt: now } : null),
        published: false,
      });
      return { status: "confirmed" as const };
    }
    if (["active", "queued", "sending", "sent"].includes(current.status)) {
      return { status: "confirmed" as const };
    }
    return { status: "unavailable" as const };
  });
}

function eventDocument(value: unknown) {
  const parsed = z.object({}).passthrough().safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Queue confirmed subscribers only for an unavailable-to-available variant transition. */
export async function queueProductStockTransition(
  storeId: string,
  event: CmsEventEnvelope,
  now = Date.now(),
) {
  const previous = eventDocument(event.previous);
  const current = eventDocument(event.payload);
  const variantId = z.string().min(1).safeParse(event.documentId);
  if (
    !previous ||
    !current ||
    !variantId.success ||
    current.stockSource === "product" ||
    stockIsAvailable(previous) ||
    !stockIsAvailable(current)
  ) {
    return { queued: 0 };
  }
  return queueVariantSubscribers(storeId, variantId.data, now);
}

async function queueVariantSubscribers(storeId: string, variantId: string, now: number) {
  const storage = await getCheckoutStorage();
  const ids: Array<string> = [];
  let offset = 0;
  while (true) {
    const page = await storage.queryDocuments({
      collections: [productStockNotificationCollection.name],
      where: [
        { field: "storeId", value: storeId, scalar: true },
        { field: "variantId", value: variantId, scalar: true },
        { field: "status", value: "active", scalar: true },
      ],
      sort: { field: "id", dir: "asc" },
      limit: 500,
      offset,
    });
    if (page.items.length === 0) {
      break;
    }
    ids.push(...page.items.map(({ id }) => id));
    offset += page.items.length;
    if (offset >= page.total) {
      break;
    }
  }
  let queued = 0;
  for (const id of ids) {
    await storage.transaction(async (transaction) => {
      if (!transaction.lockCollection) {
        throw new CmsError(
          "Stock notification queueing requires collection locks.",
          "NOT_CONFIGURED",
        );
      }
      await transaction.lockCollection(productStockNotificationCollection.name);
      const existing = await transaction.getDocument(productStockNotificationCollection.name, id);
      if (!existing || existing.deletedAt) {
        return;
      }
      const notification = notificationSchema.safeParse(existing.doc);
      if (
        !notification.success ||
        notification.data.storeId !== storeId ||
        notification.data.status !== "active"
      ) {
        return;
      }
      await writeNotification(transaction, id, existing, {
        ...notification.data,
        status: "queued",
        nextAttemptAt: now,
        stockTransitionAt: now,
        attempts: 0,
        published: false,
      });
      queued += 1;
    });
  }
  return { queued };
}

async function claimNotification(id: string, now: number) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Stock notification delivery requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(productStockNotificationCollection.name);
    const record = await transaction.getDocument(productStockNotificationCollection.name, id);
    if (!record || record.deletedAt) {
      return null;
    }
    const parsed = notificationSchema.safeParse(record.doc);
    if (!parsed.success) {
      return null;
    }
    const current = parsed.data;
    const kind: "confirmation" | "restock" =
      current.status === "pending_confirmation"
        ? "confirmation"
        : current.status === "sending"
          ? (current.deliveryKind ?? "restock")
          : "restock";
    const due = (current.nextAttemptAt ?? 0) <= now;
    const leaseExpired = current.status === "sending" && (current.leaseUntil ?? 0) <= now;
    if (
      !due ||
      !(current.status === "pending_confirmation" || current.status === "queued" || leaseExpired)
    ) {
      return null;
    }
    const attempts = leaseExpired ? current.attempts : current.attempts + 1;
    const claim = {
      ...current,
      status: "sending" as const,
      deliveryKind: kind,
      attempts,
      leaseUntil: now + 5 * 60_000,
      published: false as const,
    };
    await writeNotification(transaction, id, record, claim);
    return { id, notification: claim };
  });
}

async function finishNotification(
  id: string,
  expectedKind: "confirmation" | "restock",
  patch: Partial<StockNotification>,
) {
  const storage = await getCheckoutStorage();
  await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Stock notification delivery requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(productStockNotificationCollection.name);
    const record = await transaction.getDocument(productStockNotificationCollection.name, id);
    if (!record || record.deletedAt) {
      return;
    }
    const parsed = notificationSchema.safeParse(record.doc);
    if (
      !parsed.success ||
      parsed.data.status !== "sending" ||
      parsed.data.deliveryKind !== expectedKind
    ) {
      return;
    }
    await writeNotification(transaction, id, record, {
      ...parsed.data,
      ...patch,
      leaseUntil: undefined,
      nextAttemptAt: undefined,
      deliveryKind: undefined,
      published: false,
    });
  });
}

async function productDetails(variantId: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const variant = await transaction.getDocument(productVariantCollection.name, variantId);
    if (!variant || variant.deletedAt) {
      return null;
    }
    const productId = z.string().min(1).safeParse(variant.doc.product);
    const product = productId.success
      ? await transaction.getDocument(productCollection.name, productId.data)
      : null;
    if (!product || product.deletedAt || product.doc.published !== true) {
      return null;
    }
    return {
      title: z.string().trim().min(1).max(500).catch("product").parse(product.doc.title),
      sku: z.string().trim().min(1).max(200).catch(variantId).parse(variant.doc.sku),
      available: ownedStockIsAvailable(variant.doc, product.doc),
    };
  });
}

/** Send confirmation and restock emails from durable CMS cron work. */
export async function processDueProductStockNotifications(
  storeId: string,
  options: ProductStockNotificationOptions,
  input: { now?: number; limit?: number } = {},
) {
  const now = input.now ?? Date.now();
  const limit = z.int().min(1).max(100).catch(25).parse(input.limit);
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [productStockNotificationCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      {
        field: "status",
        op: "in",
        value: ["pending_confirmation", "queued", "sending"],
        scalar: true,
      },
    ],
    sort: { field: "nextAttemptAt", dir: "asc" },
    limit: Math.min(limit * 4, 400),
  });
  const candidates = page.items
    .filter(({ doc }) => {
      const parsed = notificationSchema.safeParse(doc);
      if (!parsed.success || (parsed.data.nextAttemptAt ?? 0) > now) {
        return false;
      }
      return parsed.data.status !== "sending" || (parsed.data.leaseUntil ?? 0) <= now;
    })
    .slice(0, limit);
  const results = { confirmed: 0, sent: 0, retried: 0, skipped: 0 };
  const adapter = getMailAdapter();
  for (const candidate of candidates) {
    const claim = await claimNotification(candidate.id, now);
    if (!claim) {
      results.skipped += 1;
      continue;
    }
    const notification = claim.notification;
    if (adapter === noopMailAdapter) {
      await finishNotification(claim.id, notification.deliveryKind, {
        status: notification.deliveryKind === "confirmation" ? "pending_confirmation" : "queued",
        attempts: Math.max(0, notification.attempts - 1),
        nextAttemptAt: now + 60 * 60_000,
      });
      results.retried += 1;
      continue;
    }
    if (notification.deliveryKind === "restock") {
      const details = await productDetails(notification.variantId);
      if (!details || !details.available) {
        await finishNotification(claim.id, "restock", { status: "active", attempts: 0 });
        results.skipped += 1;
        continue;
      }
    }
    const action = notification.deliveryKind === "confirmation" ? "confirm" : "unsubscribe";
    let actionUrl: string | null = null;
    let unsubscribeUrl: string | null = null;
    try {
      const candidateUrl = options.urlForToken(notification.token, storeId, action);
      if (isSecureTokenUrl(candidateUrl, notification.token)) {
        actionUrl = candidateUrl;
      }
      const candidateUnsubscribeUrl = options.urlForToken(
        notification.token,
        storeId,
        "unsubscribe",
      );
      if (isSecureTokenUrl(candidateUnsubscribeUrl, notification.token)) {
        unsubscribeUrl = candidateUnsubscribeUrl;
      }
    } catch {
      actionUrl = null;
    }
    if (!actionUrl || !unsubscribeUrl) {
      await finishNotification(claim.id, notification.deliveryKind, {
        status: notification.deliveryKind === "confirmation" ? "pending_confirmation" : "queued",
        attempts: Math.max(0, notification.attempts - 1),
        nextAttemptAt: now + 60 * 60_000,
      });
      results.retried += 1;
      continue;
    }
    try {
      const details =
        notification.deliveryKind === "restock"
          ? await productDetails(notification.variantId)
          : null;
      const confirmation = notification.deliveryKind === "confirmation";
      const subject = confirmation
        ? "Confirm your stock notification"
        : `${details?.title ?? "Your item"} is back in stock`;
      const text = confirmation
        ? `Confirm that you want a stock notification by opening this link:\n\n${actionUrl}\n\nTo cancel this request, unsubscribe here:\n${unsubscribeUrl}`
        : `${details?.title ?? "Your item"} (${details?.sku ?? notification.variantId}) is back in stock.\n\n${actionUrl ? `Unsubscribe from this notification: ${actionUrl}` : ""}`;
      await adapter.send({
        to: notification.email,
        subject,
        text,
        idempotencyKey: `tancommerce-stock-${notification.deliveryKind}-${claim.id}`,
      });
      if (confirmation) {
        await finishNotification(claim.id, "confirmation", {
          status: "confirmation_sent",
          confirmationSentAt: now,
          attempts: 0,
        });
        results.confirmed += 1;
      } else {
        await finishNotification(claim.id, "restock", { status: "sent", sentAt: now, attempts: 0 });
        results.sent += 1;
      }
    } catch {
      const exhausted = notification.attempts >= 10;
      const backoff = Math.min(60 * 60_000, 1000 * 2 ** Math.min(notification.attempts, 12));
      await finishNotification(claim.id, notification.deliveryKind, {
        status: exhausted
          ? "failed"
          : notification.deliveryKind === "confirmation"
            ? "pending_confirmation"
            : "queued",
        ...(exhausted ? null : { nextAttemptAt: now + backoff }),
      });
      if (exhausted) {
        results.skipped += 1;
      } else {
        results.retried += 1;
      }
    }
  }
  return results;
}

function changedStockFields(event: CmsEventEnvelope) {
  const changed = z.array(z.string()).safeParse(event.changedFields).data;
  return (
    !changed ||
    changed.some((field) =>
      ["inventory", "stockStatus", "trackInventory", "published", "isActive"].includes(field),
    )
  );
}

async function queueSharedStockTransition(
  storeId: string,
  event: CmsEventEnvelope,
  now = Date.now(),
) {
  const previous = eventDocument(event.previous);
  const current = eventDocument(event.payload);
  const before = z.int().nonnegative().safe().safeParse(previous?.sharedStockQuantity);
  const after = z.int().nonnegative().safe().safeParse(current?.sharedStockQuantity);
  const productId = z.string().min(1).safeParse(event.documentId);
  if (
    !productId.success ||
    !previous ||
    !current ||
    !before.success ||
    !after.success ||
    previous.sharedStockEnabled !== true ||
    current.sharedStockEnabled !== true ||
    current.published !== true ||
    before.data > 0 ||
    after.data <= 0
  ) {
    return { queued: 0 };
  }
  const storage = await getCheckoutStorage();
  let offset = 0;
  let queued = 0;
  while (true) {
    const variants = await storage.queryDocuments({
      collections: [productVariantCollection.name],
      publishedOnly: true,
      where: [
        { field: "product", value: productId.data, scalar: true },
        { field: "stockSource", value: "product", scalar: true },
      ],
      sort: { field: "id", dir: "asc" },
      limit: 500,
      offset,
    });
    for (const variant of variants.items) {
      queued += (await queueVariantSubscribers(storeId, variant.id, now)).queued;
    }
    offset += variants.items.length;
    if (!variants.items.length || offset >= variants.total) {
      return { queued };
    }
  }
}

/** Attach to native CMS document updates and scheduled handlers. */
export function productStockNotificationEventHandlers(
  storeId: string,
  options: ProductStockNotificationOptions,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.stock-notification-shared-restock-${suffix}`,
      on: "document.updated",
      collection: productCollection.name,
      maxAttempts: 10,
      async run({ event }) {
        await queueSharedStockTransition(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.stock-notification-restock-${suffix}`,
      on: "document.updated",
      collection: productVariantCollection.name,
      where: changedStockFields,
      maxAttempts: 10,
      async run({ event }) {
        await queueProductStockTransition(storeId, event);
      },
    }),
    defineEventHandler({
      id: `tancommerce.stock-notification-delivery-${suffix}`,
      on: "cron",
      schedule: "*/5 * * * *",
      maxAttempts: 10,
      async run() {
        await processDueProductStockNotifications(storeId, options);
      },
    }),
  ];
}

export async function productStockNotificationsAvailable(
  options: ProductStockNotificationOptions | undefined,
  storeId: string,
) {
  if (!options || !storeId || getMailAdapter() === noopMailAdapter) {
    return false;
  }
  try {
    const token = "A".repeat(43);
    for (const action of ["confirm", "unsubscribe"] as const) {
      if (!isSecureTokenUrl(options.urlForToken(token, storeId, action), token)) {
        return false;
      }
    }
    if (getCmsConfig().events?.dispatch === "manual") {
      return false;
    }
    const storage = await getStorage();
    return Boolean(
      !storage.readOnly &&
      storage.transactionMode !== "batch" &&
      storage.transactionMode !== "composite" &&
      storage.insertEvent &&
      storage.claimEvents &&
      storage.listSchedules &&
      storage.upsertSchedule &&
      storage.dueSchedules &&
      storage.setScheduleNextRun,
    );
  } catch {
    return false;
  }
}

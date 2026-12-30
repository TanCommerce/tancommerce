import { CmsError } from "@tanstack/cms-core";
import { commitDocument, isCmsError, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import {
  checkoutAttemptCollection,
  downloadDeliveryEventCollection,
  downloadGrantCollection,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  checkoutDownloadSnapshotSchema,
  parseDigitalDownloadSettings,
  resolveDigitalDownloadQuantity,
} from "./download-settings.ts";
import { downloadGrantId, issueDownloadGrants } from "./download-grants.ts";
import { refundedDownloadVariants } from "./download-refund-policy.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import type { CheckoutDownloadSnapshot } from "./download-settings.ts";
import type { GuestOrderRecoveryOptions } from "./types.ts";

const context = systemContext("authorize a shopper's private digital download");
const orderIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const grantIdSchema = z.string().regex(/^download-[a-f0-9]{64}$/);
const emptyObject = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;
const grantSchema = z.object({
  order: orderIdSchema,
  productId: z.string().min(1).max(256),
  variantId: z.string().min(1).max(256),
  assetId: z.string().min(1).max(512),
  fileName: z.string().min(1).max(180),
  expiresAt: z.preprocess(
    (value) =>
      value === undefined || value === null || value === "" || emptyObject(value)
        ? undefined
        : value,
    z.iso.datetime().optional(),
  ),
  downloadLimit: z.int().min(0).max(100_000),
  downloadCount: z.int().min(0).max(100_000),
  revokedAt: z.preprocess(
    (value) =>
      value === undefined || value === null || value === "" || emptyObject(value)
        ? undefined
        : value,
    z.iso.datetime().optional(),
  ),
});

type Grant = z.infer<typeof grantSchema>;

function unavailable(): never {
  throw new CmsError("Download is unavailable.", "NOT_FOUND");
}

function orderAllowsDownloads(value: unknown) {
  const parsed = z
    .object({
      status: z.string(),
      paymentStatus: z.string(),
      amount: z.number(),
      refundedAmount: z.number().optional().nullable(),
    })
    .safeParse(value);
  if (!parsed.success) {
    return false;
  }
  const order = parsed.data;
  if (
    order.status === "refunded" ||
    order.status === "cancelled" ||
    order.status === "partially_refunded" ||
    (order.refundedAmount ?? 0) > 0
  ) {
    return false;
  }
  if (order.paymentStatus === "paid") {
    return true;
  }
  return (
    order.paymentStatus === "no_payment_required" &&
    order.amount === 0 &&
    (order.status === "processing" || order.status === "fulfilled")
  );
}

async function ownedOrder(
  transaction: StorageOps,
  storeId: string,
  owner: string,
  orderId: string,
) {
  if (!owner.trim()) {
    return null;
  }
  const checkout = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
  if (!checkout || checkout.deletedAt || checkout.doc.cartKey !== cartId(storeId, owner)) {
    return null;
  }
  const order = await transaction.getDocument(orderCollection.name, orderId);
  return order ? downloadableOrder(order, orderId) : null;
}

type OrderRow = NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>;

function downloadableOrder(order: OrderRow, orderId: string) {
  if (order.deletedAt || order.doc.published === true || order.doc.checkoutAttemptId !== orderId) {
    return null;
  }
  const snapshot = z
    .array(checkoutDownloadSnapshotSchema)
    .max(100)
    .safeParse(order.doc.downloadSnapshot);
  if (!snapshot.success) {
    return null;
  }
  if (orderAllowsDownloads(order.doc)) {
    return snapshot.data;
  }
  const refunded = refundedDownloadVariants(order.doc, orderId);
  return refunded ? snapshot.data.filter((line) => !refunded.has(line.variantId)) : null;
}

type DownloadOrderLookup = (
  transaction: StorageOps,
  orderId: string,
) => Promise<ReadonlyArray<CheckoutDownloadSnapshot> | null>;

function recoveredDownloadOrder(
  request: Request,
  options: GuestOrderRecoveryOptions,
): DownloadOrderLookup {
  return async (transaction, orderId) => {
    const { readRecoveredGuestOrder } = await import("./guest-order-recovery.ts");
    const order = await readRecoveredGuestOrder(transaction, request, options);
    return order?.id === orderId ? downloadableOrder(order, orderId) : null;
  };
}

function belongsToOrder(grant: Grant, snapshot: ReadonlyArray<CheckoutDownloadSnapshot>) {
  return snapshot.some(
    (line) =>
      line.productId === grant.productId &&
      line.variantId === grant.variantId &&
      line.files.some((file) => file.assetId === grant.assetId && file.name === grant.fileName) &&
      line.downloadLimit === grant.downloadLimit,
  );
}

function isAvailable(grant: Grant, now: number) {
  return (
    !grant.revokedAt &&
    (!grant.expiresAt || Date.parse(grant.expiresAt) > now) &&
    (grant.downloadLimit === 0 || grant.downloadCount < grant.downloadLimit)
  );
}

export type ShopperDownloadGrant = {
  grantId: string;
  fileName: string;
  authorizedDownloads: number;
  downloadLimit: number;
  expiresAt: string | null;
  available: boolean;
};

export type AdminDownloadGrant = ShopperDownloadGrant & {
  revision: number;
  revoked: boolean;
};

async function authorizedDownloadOrder(
  transaction: StorageOps,
  input: {
    storeId: string;
    orderId: string;
    authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
  },
) {
  const orderId = orderIdSchema.parse(input.orderId);
  const order = await transaction.getDocument(orderCollection.name, orderId);
  const attempt = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.checkoutAttemptId !== orderId ||
    !attempt ||
    attempt.deletedAt ||
    attempt.doc.storeId !== input.storeId
  ) {
    unavailable();
  }
  let allowed: boolean;
  try {
    allowed = (await input.authorize({ transaction, orderId })) === true;
  } catch {
    throw new CmsError("Order authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    unavailable();
  }
  const snapshot = z
    .array(checkoutDownloadSnapshotSchema)
    .max(100)
    .safeParse(order.doc.downloadSnapshot);
  return { order, snapshot: snapshot.success ? snapshot.data : [] };
}

/** List merchant-visible download controls without exposing private asset identifiers. */
export async function listAuthorizedAdminDownloadGrants(input: {
  storeId: string;
  orderId: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}): Promise<Array<AdminDownloadGrant>> {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const { order, snapshot } = await authorizedDownloadOrder(transaction, input);
    const permitted = downloadableOrder(order, input.orderId);
    const page = await transaction.queryDocuments({
      collections: [downloadGrantCollection.name],
      where: [{ field: "order", value: input.orderId, scalar: true }],
      sort: { field: "id", dir: "asc" },
      limit: 100,
    });
    return page.items
      .filter((row) => !row.deletedAt)
      .filter((row) => {
        const grant = grantSchema.safeParse(row.doc);
        // Retired permissions remain private audit records after regeneration.
        return !grant.success || !grant.data.revokedAt || belongsToOrder(grant.data, snapshot);
      })
      .map((row) => {
        const grant = grantSchema.safeParse(row.doc);
        const revision = z.int().positive().safeParse(row.doc._revision);
        if (
          !grant.success ||
          !revision.success ||
          grant.data.order !== input.orderId ||
          !belongsToOrder(grant.data, snapshot)
        ) {
          unavailable();
        }
        return {
          grantId: row.id,
          fileName: grant.data.fileName,
          authorizedDownloads: grant.data.downloadCount,
          downloadLimit: grant.data.downloadLimit,
          expiresAt: grant.data.expiresAt ?? null,
          available: Boolean(
            permitted &&
            belongsToOrder(grant.data, permitted) &&
            isAvailable(grant.data, Date.now()),
          ),
          revoked: Boolean(grant.data.revokedAt),
          revision: revision.data,
        };
      });
  });
}

/**
 * Replace the order's download snapshot with current files for purchased lines.
 * Existing usage, expiry and revocation are retained.
 */
export async function regenerateAuthorizedAdminDownloadPermissions(input: {
  storeId: string;
  orderId: string;
  staffId: string;
  confirmReplace: true;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const staffId = z.string().min(1).max(256).parse(input.staffId);
  if (input.confirmReplace !== true) {
    throw new CmsError("Confirm replacement of download permissions.", "BAD_REQUEST");
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const { order, snapshot } = await authorizedDownloadOrder(transaction, input);
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, input.orderId);
    if (
      !attempt ||
      attempt.deletedAt ||
      hasMarketplaceState(attempt.doc) ||
      hasMarketplaceState(order.doc) ||
      order.doc.salesChannel === "pos" ||
      !orderAllowsDownloads(order.doc) ||
      !["paid", "processing", "fulfilled"].includes(String(order.doc.status)) ||
      (typeof order.doc.refundedAmount === "number" && order.doc.refundedAmount > 0) ||
      (order.doc.refundLedger !== undefined &&
        order.doc.refundLedger !== null &&
        (typeof order.doc.refundLedger !== "object" ||
          Array.isArray(order.doc.refundLedger) ||
          Object.keys(order.doc.refundLedger).length > 0)) ||
      attempt.doc.paymentStatus !== order.doc.paymentStatus
    ) {
      throw new CmsError("This order cannot regenerate download permissions.", "CONFLICT");
    }
    const items = z
      .array(
        z.object({
          productId: z.string().min(1).max(256),
          variantId: z.string().min(1).max(256),
          quantity: z.int().positive().safe(),
        }),
      )
      .max(100)
      .safeParse(order.doc.items);
    if (
      !items.success ||
      !items.data.length ||
      new Set(items.data.map((line) => line.variantId)).size !== items.data.length
    ) {
      throw new CmsError("Order download data is inconsistent.", "CONFLICT");
    }
    const next: Array<CheckoutDownloadSnapshot> = [];
    if (!transaction.lockCollection) {
      throw new CmsError("Download regeneration requires storage locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productCollection.name);
    await transaction.lockCollection(productVariantCollection.name);
    await transaction.lockCollection(downloadGrantCollection.name);
    await transaction.lockCollection(downloadDeliveryEventCollection.name);
    for (const line of items.data) {
      const product = await transaction.getDocument(productCollection.name, line.productId);
      const variant = await transaction.getDocument(productVariantCollection.name, line.variantId);
      if (
        !product ||
        product.deletedAt ||
        product.doc.published !== true ||
        !variant ||
        variant.deletedAt ||
        variant.doc.published !== true ||
        variant.doc.isActive === false ||
        variant.doc.product !== line.productId
      ) {
        throw new CmsError("A purchased product is unavailable.", "CONFLICT");
      }
      const productSettings = parseDigitalDownloadSettings(product.doc);
      const variantSettings = parseDigitalDownloadSettings(variant.doc);
      if (!productSettings || !variantSettings) {
        throw new CmsError("Product download settings are invalid.", "CONFLICT");
      }
      const useVariantDownloads =
        product.doc.productType === "variable" || variantSettings.files.length > 0;
      const settings =
        product.doc.productType === "bundle"
          ? { files: [], downloadLimit: 0, expiryDays: 0 }
          : resolveDigitalDownloadQuantity(
              useVariantDownloads ? variantSettings : productSettings,
              useVariantDownloads ? variant.doc : product.doc,
              line.quantity,
            );
      if (!settings) {
        throw new CmsError("Product download limits are unavailable.", "CONFLICT");
      }
      if (settings.files.length) {
        next.push({ ...line, ...settings });
      }
    }
    if (next.reduce((count, line) => count + line.files.length, 0) > 100) {
      throw new CmsError("Order download settings exceed the supported limit.", "CONFLICT");
    }
    const expected = new Map(
      next.flatMap((line) =>
        line.files.map(
          (file) =>
            [downloadGrantId(input.orderId, line.variantId, file.assetId), { line, file }] as const,
        ),
      ),
    );
    const page = await transaction.queryDocuments({
      collections: [downloadGrantCollection.name],
      where: [{ field: "order", value: input.orderId, scalar: true }],
      limit: 101,
    });
    if (
      page.total > 100 ||
      page.items.length > 100 ||
      new Set([...page.items.map((row) => row.id), ...expected.keys()]).size > 100
    ) {
      throw new CmsError("Order download history exceeds the supported limit.", "CONFLICT");
    }
    let retained = 0;
    let revoked = 0;
    const existingIds = new Set<string>();
    for (const row of page.items) {
      const grant = grantSchema.safeParse(row.doc);
      if (
        !grant.success ||
        row.deletedAt ||
        grant.data.order !== input.orderId ||
        row.id !== downloadGrantId(input.orderId, grant.data.variantId, grant.data.assetId) ||
        (!grant.data.revokedAt && !belongsToOrder(grant.data, snapshot)) ||
        !items.data.some(
          (item) =>
            item.productId === grant.data.productId && item.variantId === grant.data.variantId,
        )
      ) {
        throw new CmsError("Order download history is inconsistent.", "CONFLICT");
      }
      existingIds.add(row.id);
      const current = expected.get(row.id);
      if (
        current &&
        (current.line.productId !== grant.data.productId ||
          current.file.name !== grant.data.fileName)
      ) {
        throw new CmsError("A download identity changed. Use a new asset ID.", "CONFLICT");
      }
      const revision = z.int().positive().parse(row.doc._revision);
      if (current) {
        retained++;
        if (grant.data.downloadLimit !== current.line.downloadLimit) {
          await commitDocument(
            downloadGrantCollection.name,
            row.id,
            {
              ...row.doc,
              downloadLimit: current.line.downloadLimit,
              published: false,
            },
            {
              ctx: context,
              actor: `tancommerce-download-regenerate:${staffId}`,
              expectedRevision: revision,
              expectedPendingVersion: 0,
            },
          );
        }
      } else if (!grant.data.revokedAt) {
        revoked++;
        await commitDocument(
          downloadGrantCollection.name,
          row.id,
          {
            ...row.doc,
            revokedAt: new Date().toISOString(),
            published: false,
          },
          {
            ctx: context,
            actor: `tancommerce-download-regenerate:${staffId}`,
            expectedRevision: revision,
            expectedPendingVersion: 0,
          },
        );
      }
    }
    for (const id of expected.keys()) {
      if (!existingIds.has(id)) {
        const existing = await transaction.getDocument(downloadGrantCollection.name, id);
        const deliveries = await transaction.queryDocuments({
          collections: [downloadDeliveryEventCollection.name],
          where: [{ field: "grantId", value: id, scalar: true }],
          limit: 1,
        });
        if (existing || deliveries.total > 0 || deliveries.items.length > 0) {
          throw new CmsError("Download history requires manual review.", "CONFLICT");
        }
      }
    }
    await issueDownloadGrants(transaction, input.orderId, next);
    await commitDocument(
      orderCollection.name,
      input.orderId,
      {
        ...order.doc,
        downloadSnapshot: next,
        published: false,
      },
      {
        ctx: context,
        actor: `tancommerce-download-regenerate:${staffId}`,
        expectedRevision: z.int().positive().parse(order.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return { status: "regenerated" as const, created: expected.size - retained, retained, revoked };
  });
}

/** Change a grant without resetting its count or expiry. Stale edits cannot overwrite newer changes. */
export async function setAuthorizedAdminDownloadAccess(input: {
  storeId: string;
  orderId: string;
  grantId: string;
  expectedRevision: number;
  revoked: boolean;
  staffId: string;
  authorize: (value: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const grantId = grantIdSchema.parse(input.grantId);
  const expectedRevision = z.int().positive().parse(input.expectedRevision);
  const staffId = z.string().min(1).max(256).parse(input.staffId);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const { order, snapshot } = await authorizedDownloadOrder(transaction, input);
    const row = await transaction.getDocument(downloadGrantCollection.name, grantId);
    const grant = grantSchema.safeParse(row?.doc);
    if (
      !row ||
      row.deletedAt ||
      !grant.success ||
      grant.data.order !== input.orderId ||
      !belongsToOrder(grant.data, snapshot)
    ) {
      unavailable();
    }
    const revision = z.int().positive().parse(row.doc._revision);
    if (revision !== expectedRevision) {
      throw new CmsError("Download access changed. Refresh the order.", "CONFLICT");
    }
    if (Boolean(grant.data.revokedAt) === input.revoked) {
      return { status: "unchanged" as const, revision };
    }
    if (
      !input.revoked &&
      (!belongsToOrder(grant.data, downloadableOrder(order, input.orderId) ?? []) ||
        !isAvailable({ ...grant.data, revokedAt: undefined }, Date.now()))
    ) {
      throw new CmsError("This download cannot be restored.", "CONFLICT");
    }
    const { revokedAt: _revokedAt, ...remaining } = row.doc;
    await commitDocument(
      downloadGrantCollection.name,
      grantId,
      {
        ...remaining,
        ...(input.revoked ? { revokedAt: new Date().toISOString() } : null),
        published: false,
      },
      {
        ctx: context,
        actor: `tancommerce-download-access:${staffId}`,
        expectedRevision: revision,
        expectedPendingVersion: 0,
      },
    );
    return { status: "updated" as const, revision: revision + 1 };
  });
}

/** List owned grants without exposing the host's asset identifiers or storage paths. */
export async function listOwnedDownloadGrants(
  storeId: string,
  owner: string,
  orderId: string,
): Promise<Array<ShopperDownloadGrant>> {
  if (!orderIdSchema.safeParse(orderId).success || !owner.trim()) {
    unavailable();
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const owned = await ownedOrder(transaction, storeId, owner, orderId);
    if (!owned) {
      unavailable();
    }
    return listDownloadGrants(transaction, orderId, owned);
  });
}

/** The recovery order has already been authenticated in this transaction. */
export async function listRecoveredOrderDownloads(transaction: StorageOps, order: OrderRow) {
  const snapshot = downloadableOrder(order, order.id);
  return snapshot ? listDownloadGrants(transaction, order.id, snapshot) : [];
}

async function listDownloadGrants(
  transaction: StorageOps,
  orderId: string,
  snapshot: ReadonlyArray<CheckoutDownloadSnapshot>,
): Promise<Array<ShopperDownloadGrant>> {
  const page = await transaction.queryDocuments({
    collections: [downloadGrantCollection.name],
    where: [{ field: "order", value: orderId, scalar: true }],
    sort: { field: "id", dir: "asc" },
    limit: 100,
  });
  const now = Date.now();
  const grants: Array<ShopperDownloadGrant> = [];
  for (const row of page.items) {
    if (row.deletedAt) {
      continue;
    }
    const parsed = grantSchema.safeParse(row.doc);
    if (!parsed.success || parsed.data.order !== orderId) {
      unavailable();
    }
    // A refunded variant is omitted from the authorized snapshot.
    if (!belongsToOrder(parsed.data, snapshot)) {
      continue;
    }
    grants.push({
      grantId: row.id,
      fileName: parsed.data.fileName,
      authorizedDownloads: parsed.data.downloadCount,
      downloadLimit: parsed.data.downloadLimit,
      expiresAt: parsed.data.expiresAt ?? null,
      available: isAvailable(parsed.data, now),
    });
  }
  return grants;
}

/** List private download grants grouped by the shopper's existing order pages. */
export async function listShopperDownloadLibrary(storeId: string, owner: string, cursor?: string) {
  const { listShopperOrders } = await import("./shopper-order-history.ts");
  const page = await listShopperOrders(storeId, owner, { cursor, limit: 10 });
  const orders: Array<{
    orderId: string;
    orderNumber: string;
    downloads: Array<ShopperDownloadGrant>;
  }> = [];
  for (const { orderId, orderNumber } of page.items) {
    try {
      const downloads = await listOwnedDownloadGrants(storeId, owner, orderId);
      if (downloads.length > 0) {
        orders.push({ orderId, orderNumber, downloads });
      }
    } catch (error) {
      // A physical, refunded, or concurrently withdrawn order has no accessible grants.
      if (!isCmsError(error) || error.code !== "NOT_FOUND") {
        throw error;
      }
    }
  }
  return { orders, nextCursor: page.nextCursor };
}

export type AuthorizedDownload = {
  assetId: string;
  fileName: string;
  productId: string;
  variantId: string;
  orderId: string;
  authorizedDownloads: number;
};

export type PendingDownloadDelivery = AuthorizedDownload & {
  /** Download count observed before host storage retrieval. */
  expectedDownloadCount: number;
};

/**
 * Host server routes call this after resolving the current shopper identity. It does not consume
 * a download, so the host can fail closed when private storage cannot provide the asset.
 */
export async function prepareOwnedDownloadDelivery(
  storeId: string,
  owner: string,
  grantId: string,
): Promise<PendingDownloadDelivery> {
  return prepareDownloadDelivery(grantId, (transaction, orderId) =>
    ownedOrder(transaction, storeId, owner, orderId),
  );
}

export function prepareRecoveredDownloadDelivery(
  request: Request,
  options: GuestOrderRecoveryOptions,
  grantId: string,
) {
  return prepareDownloadDelivery(grantId, recoveredDownloadOrder(request, options));
}

async function prepareDownloadDelivery(
  grantId: string,
  readOrder: DownloadOrderLookup,
): Promise<PendingDownloadDelivery> {
  if (!grantIdSchema.safeParse(grantId).success) {
    unavailable();
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const row = await transaction.getDocument(downloadGrantCollection.name, grantId);
    if (!row || row.deletedAt) {
      unavailable();
    }
    const parsed = grantSchema.safeParse(row.doc);
    if (!parsed.success) {
      unavailable();
    }
    const grant = parsed.data;
    const snapshot = await readOrder(transaction, grant.order);
    const now = Date.now();
    if (!snapshot || !belongsToOrder(grant, snapshot) || !isAvailable(grant, now)) {
      unavailable();
    }
    return {
      assetId: grant.assetId,
      fileName: grant.fileName,
      productId: grant.productId,
      variantId: grant.variantId,
      orderId: grant.order,
      authorizedDownloads: grant.downloadCount + 1,
      expectedDownloadCount: grant.downloadCount,
    };
  });
}

/**
 * Consume a prepared download only after the host successfully resolves private bytes. The
 * count check makes concurrent requests compete for a single remaining use.
 */
export async function consumeOwnedDownloadDelivery(
  storeId: string,
  owner: string,
  grantId: string,
  expectedDownloadCount: number,
): Promise<AuthorizedDownload> {
  return consumeDownloadDelivery(storeId, grantId, expectedDownloadCount, (transaction, orderId) =>
    ownedOrder(transaction, storeId, owner, orderId),
  );
}

export function consumeRecoveredDownloadDelivery(
  storeId: string,
  request: Request,
  options: GuestOrderRecoveryOptions,
  grantId: string,
  expectedDownloadCount: number,
) {
  return consumeDownloadDelivery(
    storeId,
    grantId,
    expectedDownloadCount,
    recoveredDownloadOrder(request, options),
  );
}

async function consumeDownloadDelivery(
  storeId: string,
  grantId: string,
  expectedDownloadCount: number,
  readOrder: DownloadOrderLookup,
): Promise<AuthorizedDownload> {
  if (
    !grantIdSchema.safeParse(grantId).success ||
    !Number.isSafeInteger(expectedDownloadCount) ||
    expectedDownloadCount < 0
  ) {
    unavailable();
  }
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const row = await transaction.getDocument(downloadGrantCollection.name, grantId);
    if (!row || row.deletedAt) {
      unavailable();
    }
    const parsed = grantSchema.safeParse(row.doc);
    if (!parsed.success) {
      unavailable();
    }
    const grant = parsed.data;
    const snapshot = await readOrder(transaction, grant.order);
    if (
      !snapshot ||
      !belongsToOrder(grant, snapshot) ||
      grant.downloadCount !== expectedDownloadCount ||
      !isAvailable(grant, Date.now())
    ) {
      unavailable();
    }
    const authorizedDownloads = grant.downloadCount + 1;
    const eventId = `delivery-${row.id.slice("download-".length)}-${authorizedDownloads}`;
    const existingEvent = await transaction.getDocument(
      downloadDeliveryEventCollection.name,
      eventId,
    );
    if (existingEvent) {
      unavailable();
    }
    await commitDocument(
      downloadDeliveryEventCollection.name,
      eventId,
      {
        storeId,
        grantId: row.id,
        orderId: grant.order,
        productId: grant.productId,
        variantId: grant.variantId,
        fileName: grant.fileName,
        downloadNumber: authorizedDownloads,
        authorizedAt: new Date().toISOString(),
        published: false,
      },
      {
        ctx: context,
        actor: "tancommerce-download-authorization",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    await commitDocument(
      downloadGrantCollection.name,
      row.id,
      { ...row.doc, downloadCount: authorizedDownloads, published: false },
      {
        ctx: context,
        actor: "tancommerce-download-authorization",
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return {
      assetId: grant.assetId,
      fileName: grant.fileName,
      productId: grant.productId,
      variantId: grant.variantId,
      orderId: grant.order,
      authorizedDownloads,
    };
  });
}

/** Authorize and consume one download when no host-storage lookup is needed between the checks. */
export async function authorizeOwnedDownload(
  storeId: string,
  owner: string,
  grantId: string,
): Promise<AuthorizedDownload> {
  const pending = await prepareOwnedDownloadDelivery(storeId, owner, grantId);
  return consumeOwnedDownloadDelivery(storeId, owner, grantId, pending.expectedDownloadCount);
}

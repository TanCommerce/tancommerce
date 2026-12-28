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
} from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { checkoutDownloadSnapshotSchema } from "./download-settings.ts";
import type { CheckoutDownloadSnapshot } from "./download-settings.ts";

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
    .object({ status: z.string(), paymentStatus: z.string(), amount: z.number() })
    .safeParse(value);
  if (!parsed.success) {
    return false;
  }
  const order = parsed.data;
  if (order.status === "refunded" || order.status === "cancelled") {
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
  const checkout = await transaction.getDocument(checkoutAttemptCollection.name, orderId);
  if (!checkout || checkout.deletedAt || checkout.doc.cartKey !== cartId(storeId, owner)) {
    return null;
  }
  const order = await transaction.getDocument(orderCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.checkoutAttemptId !== orderId ||
    !orderAllowsDownloads(order.doc)
  ) {
    return null;
  }
  const snapshot = z
    .array(checkoutDownloadSnapshotSchema)
    .max(100)
    .safeParse(order.doc.downloadSnapshot);
  if (!snapshot.success) {
    return null;
  }
  return { order, snapshot: snapshot.data };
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
    const page = await transaction.queryDocuments({
      collections: [downloadGrantCollection.name],
      where: [{ field: "order", value: input.orderId, scalar: true }],
      sort: { field: "id", dir: "asc" },
      limit: 100,
    });
    return page.items
      .filter((row) => !row.deletedAt)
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
          available: orderAllowsDownloads(order.doc) && isAvailable(grant.data, Date.now()),
          revoked: Boolean(grant.data.revokedAt),
          revision: revision.data,
        };
      });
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
      (!orderAllowsDownloads(order.doc) ||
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
      if (
        !parsed.success ||
        parsed.data.order !== orderId ||
        !belongsToOrder(parsed.data, owned.snapshot)
      ) {
        unavailable();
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
  });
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
  if (!grantIdSchema.safeParse(grantId).success || !owner.trim()) {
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
    const owned = await ownedOrder(transaction, storeId, owner, grant.order);
    const now = Date.now();
    if (!owned || !belongsToOrder(grant, owned.snapshot) || !isAvailable(grant, now)) {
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
  if (
    !grantIdSchema.safeParse(grantId).success ||
    !owner.trim() ||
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
    const owned = await ownedOrder(transaction, storeId, owner, grant.order);
    if (
      !owned ||
      !belongsToOrder(grant, owned.snapshot) ||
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

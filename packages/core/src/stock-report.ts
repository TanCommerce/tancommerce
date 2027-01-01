import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import { loadStoreStockAlertSettings, resolveLowStockThreshold } from "./stock-alert-settings.ts";

const reportInputSchema = z.strictObject({
  filter: z.enum(["all", "low", "out", "most-stocked"]),
  search: z.string().trim().max(100).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14})$/)
    .optional(),
  limit: z.int().min(1).max(50).optional(),
});
const variantSchema = z.object({
  product: z.string().trim().min(1).max(256),
  sku: z.string().trim().min(1).max(256),
  trackInventory: z.boolean(),
  inventory: z.int().nonnegative().safe(),
  lowStockAmountOverrideEnabled: z.unknown().optional(),
  lowStockAmount: z.unknown().optional(),
  backorders: z.enum(["inherit", "no", "notify", "allow"]).default("inherit"),
});
const productSchema = z.object({
  title: z.string().trim().min(1).max(500),
  lowStockAmountOverride: z.unknown().optional(),
  backorders: z.enum(["no", "notify", "allow"]).default("no"),
});
const batchSize = 100;

type StockReportFilter = z.infer<typeof reportInputSchema>["filter"];
type StockReportItem = {
  variantId: string;
  productId: string;
  productTitle: string;
  sku: string;
  /** Present when multiple variations draw from the same product stock. */
  stockProductId?: string;
  quantity: number;
  lowStockThreshold?: number;
  stockStatus: "in_stock" | "out_of_stock" | "on_backorder";
};

function compareVariantIds(a: string, b: string) {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    const numericOrder = BigInt(a) - BigInt(b);
    if (numericOrder !== 0n) {
      return numericOrder < 0n ? -1 : 1;
    }
  } else if (aNumeric !== bNumeric) {
    return aNumeric ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function requireStaffStockReportAccess(context: CmsOpContext) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    !session.permissions.includes("content.read") ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Stock reports require an authenticated CMS staff session.", "FORBIDDEN");
  }
  return session;
}

function matchesStockFilter(
  quantity: number,
  filter: StockReportFilter,
  lowStockThreshold: number,
  outOfStockThreshold: number,
) {
  if (filter === "low") {
    return quantity > outOfStockThreshold && quantity <= lowStockThreshold;
  }
  if (filter === "out") {
    return quantity <= outOfStockThreshold;
  }
  if (filter === "most-stocked") {
    return quantity > Math.max(lowStockThreshold, outOfStockThreshold);
  }
  return true;
}

function stockStatus(
  quantity: number,
  backorders: "no" | "notify" | "allow",
): StockReportItem["stockStatus"] {
  if (quantity <= 0) {
    return backorders === "no" ? "out_of_stock" : "on_backorder";
  }
  return "in_stock";
}

function parseCursor(cursor: string | undefined) {
  if (!cursor) {
    return 0;
  }
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset)) {
    throw new CmsError("The stock report cursor is invalid.", "BAD_REQUEST");
  }
  return offset;
}

export async function stockReportPage(input: {
  storage: Pick<StorageOps, "getDocuments" | "queryDocuments">;
  filter: StockReportFilter;
  search?: string;
  cursor?: string;
  limit: number;
  lowStockThreshold: number;
  outOfStockThreshold: number;
}): Promise<{ items: Array<StockReportItem>; nextCursor: string | null }> {
  const { storage, filter, search, limit, lowStockThreshold, outOfStockThreshold } = input;
  const shared = await storage.queryDocuments({
    collections: [productVariantCollection.name],
    publishedOnly: true,
    where: [{ field: "stockSource", op: "eq", value: "product", scalar: true }],
    limit: 1,
  });
  if (shared.items.length) {
    return sharedStockReportPage(input);
  }
  const start = parseCursor(input.cursor);
  let offset = filter === "most-stocked" ? 0 : start;
  const normalizedSearch = search?.toLocaleLowerCase();
  const where = [
    { field: "trackInventory", op: "eq" as const, value: true, scalar: true },
    ...(filter === "low" || filter === "most-stocked"
      ? [{ field: "inventory", op: "gt" as const, value: outOfStockThreshold, scalar: true }]
      : filter === "out"
        ? [{ field: "inventory", op: "lte" as const, value: outOfStockThreshold, scalar: true }]
        : []),
  ];
  const items: Array<StockReportItem> = [];
  let mostStockedBoundary: number | undefined;

  const mostStockedResult = () => {
    items.sort((a, b) => {
      if (a.quantity !== b.quantity) {
        return b.quantity - a.quantity;
      }
      return compareVariantIds(a.variantId, b.variantId);
    });
    return {
      items: items.slice(start, start + limit),
      nextCursor: items.length > start + limit ? String(start + limit) : null,
    };
  };

  while (true) {
    let page: Awaited<ReturnType<typeof storage.queryDocuments>>;
    try {
      page = await storage.queryDocuments({
        collections: [productVariantCollection.name],
        publishedOnly: true,
        where,
        sort:
          filter === "most-stocked"
            ? { field: "inventory", dir: "desc" }
            : { field: "id", dir: "asc" },
        limit: batchSize,
        offset,
      });
    } catch {
      throw new CmsError("The stock report inventory query is unavailable.", "INTERNAL");
    }
    if (page.items.length === 0) {
      return filter === "most-stocked" ? mostStockedResult() : { items, nextCursor: null };
    }

    const parsedVariants = page.items.map((record) => {
      const parsed = variantSchema.safeParse(record.doc);
      if (!parsed.success || !parsed.data.trackInventory) {
        throw new CmsError("Published stock report data is invalid.", "INTERNAL");
      }
      return { record, variant: parsed.data };
    });
    let passedMostStockedBoundary = false;
    const productIds = [...new Set(parsedVariants.map(({ variant }) => variant.product))];
    let productRows: Array<IndexedDocumentRecord>;
    try {
      productRows = await storage.getDocuments(productCollection.name, productIds);
    } catch {
      throw new CmsError("The stock report product lookup is unavailable.", "INTERNAL");
    }
    const products = new Map(productRows.map((row) => [row.id, row]));

    for (let index = 0; index < parsedVariants.length; index += 1) {
      const { record, variant } = parsedVariants[index];
      if (
        filter === "most-stocked" &&
        mostStockedBoundary !== undefined &&
        variant.inventory < mostStockedBoundary
      ) {
        passedMostStockedBoundary = true;
        break;
      }
      const productRow = products.get(variant.product);
      const product = productRow ? productSchema.safeParse(productRow.doc) : null;
      if (!productRow || productRow.deletedAt || productRow.published !== true) {
        continue;
      }
      if (!product?.success) {
        throw new CmsError("Published stock report product data is invalid.", "INTERNAL");
      }
      if (
        normalizedSearch &&
        !product.data.title.toLocaleLowerCase().includes(normalizedSearch) &&
        !variant.sku.toLocaleLowerCase().includes(normalizedSearch)
      ) {
        continue;
      }

      const effectiveThreshold = resolveLowStockThreshold(variant, product.data, lowStockThreshold);
      if (!matchesStockFilter(variant.inventory, filter, effectiveThreshold, outOfStockThreshold)) {
        continue;
      }
      const effectiveBackorders =
        variant.backorders === "inherit" ? product.data.backorders : variant.backorders;
      items.push({
        variantId: record.id,
        productId: variant.product,
        productTitle: product.data.title,
        sku: variant.sku,
        quantity: variant.inventory,
        ...(effectiveThreshold !== lowStockThreshold
          ? { lowStockThreshold: effectiveThreshold }
          : null),
        stockStatus: stockStatus(variant.inventory, effectiveBackorders),
      });
      if (filter === "most-stocked" && items.length === start + limit + 1) {
        mostStockedBoundary = variant.inventory;
      }
      if (items.length > limit) {
        if (filter === "most-stocked") {
          continue;
        }
        return {
          items: items.slice(0, limit),
          nextCursor: String(offset + index),
        };
      }
    }

    if (filter === "most-stocked") {
      if (passedMostStockedBoundary || page.items.length < batchSize) {
        return mostStockedResult();
      }
      offset += page.items.length;
      continue;
    }

    offset += page.items.length;
    if (page.items.length < batchSize) {
      return { items, nextCursor: null };
    }
  }
}

async function sharedStockReportPage(input: {
  storage: Pick<StorageOps, "getDocuments" | "queryDocuments">;
  filter: StockReportFilter;
  search?: string;
  cursor?: string;
  limit: number;
  lowStockThreshold: number;
  outOfStockThreshold: number;
}): Promise<{ items: Array<StockReportItem>; nextCursor: string | null }> {
  const { storage, filter, limit, lowStockThreshold, outOfStockThreshold } = input;
  const start = parseCursor(input.cursor);
  const search = input.search?.toLocaleLowerCase();
  let offset = 0;
  let matched = 0;
  const candidates: Array<StockReportItem> = [];
  while (true) {
    const page = await storage.queryDocuments({
      collections: [productVariantCollection.name],
      publishedOnly: true,
      sort: { field: "id", dir: "asc" },
      limit: batchSize,
      offset,
    });
    const productIds = [
      ...new Set(
        page.items.flatMap(({ doc }) => (typeof doc.product === "string" ? [doc.product] : [])),
      ),
    ];
    const products = new Map(
      (await storage.getDocuments(productCollection.name, productIds)).map((row) => [row.id, row]),
    );
    for (const record of page.items) {
      const shared = record.doc.stockSource === "product";
      if (!shared && record.doc.trackInventory !== true) {
        continue;
      }
      const variant = variantSchema.safeParse(
        shared ? { ...record.doc, trackInventory: true, inventory: 0 } : record.doc,
      );
      if (!variant.success) {
        throw new CmsError("Published stock report data is invalid.", "INTERNAL");
      }
      const productRow = products.get(variant.data.product);
      const product = productRow && productSchema.safeParse(productRow.doc);
      if (!productRow || productRow.deletedAt || !productRow.published || !product?.success) {
        continue;
      }
      const quantity = shared
        ? z.int().nonnegative().safe().safeParse(productRow.doc.sharedStockQuantity)
        : { success: true as const, data: variant.data.inventory };
      if (
        shared &&
        (productRow.doc.productType !== "variable" ||
          productRow.doc.sharedStockEnabled !== true ||
          !quantity.success)
      ) {
        throw new CmsError("Shared stock report data is invalid.", "INTERNAL");
      }
      if (!quantity.success) {
        continue;
      }
      if (
        search &&
        !product.data.title.toLocaleLowerCase().includes(search) &&
        !variant.data.sku.toLocaleLowerCase().includes(search)
      ) {
        continue;
      }
      const threshold = resolveLowStockThreshold(
        shared ? {} : variant.data,
        product.data,
        lowStockThreshold,
      );
      if (!matchesStockFilter(quantity.data, filter, threshold, outOfStockThreshold)) {
        continue;
      }
      const policy =
        shared || variant.data.backorders === "inherit"
          ? product.data.backorders
          : variant.data.backorders;
      const item: StockReportItem = {
        variantId: record.id,
        productId: variant.data.product,
        productTitle: product.data.title,
        sku: variant.data.sku,
        quantity: quantity.data,
        ...(shared ? { stockProductId: variant.data.product } : null),
        ...(threshold !== lowStockThreshold ? { lowStockThreshold: threshold } : null),
        stockStatus: stockStatus(quantity.data, policy),
      };
      if (filter === "most-stocked") {
        candidates.push(item);
      } else if (matched++ >= start) {
        candidates.push(item);
        if (candidates.length > limit) {
          return { items: candidates.slice(0, limit), nextCursor: String(start + limit) };
        }
      }
    }
    if (filter === "most-stocked") {
      candidates.sort(
        (a, b) => b.quantity - a.quantity || compareVariantIds(a.variantId, b.variantId),
      );
      candidates.splice(start + limit + 1);
    }
    offset += page.items.length;
    if (page.items.length < batchSize) {
      const selected = filter === "most-stocked" ? candidates.slice(start) : candidates;
      return {
        items: selected.slice(0, limit),
        nextCursor: selected.length > limit ? String(start + limit) : null,
      };
    }
  }
}

export function stockReportOps() {
  return [
    defineOp({
      name: "tancommerceGetStockReport",
      method: "GET",
      access: "public",
      description:
        "List published tracked product variants by current inventory for authorized CMS staff.",
      input: reportInputSchema,
      async run(input, context) {
        const session = requireStaffStockReportAccess(context);
        const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(session, productCollection.name, "read");
        assertCollectionAccess(session, productVariantCollection.name, "read");

        const data = reportInputSchema.parse(input);
        const storage = await getStorage();
        const settings = await loadStoreStockAlertSettings(storage);
        const result = await stockReportPage({
          storage,
          filter: data.filter,
          search: data.search,
          cursor: data.cursor,
          limit: data.limit ?? 20,
          lowStockThreshold: Math.max(settings.lowStockThreshold, 1),
          outOfStockThreshold: Math.max(settings.outOfStockThreshold, 0),
        });
        return {
          filter: data.filter,
          lowStockThreshold: Math.max(settings.lowStockThreshold, 1),
          outOfStockThreshold: Math.max(settings.outOfStockThreshold, 0),
          ...result,
        };
      },
    }),
  ] as const;
}

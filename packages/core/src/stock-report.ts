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
  quantity: number;
  lowStockThreshold?: number;
  stockStatus: "in_stock" | "out_of_stock" | "on_backorder";
};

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
  let offset = parseCursor(input.cursor);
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
      return { items, nextCursor: null };
    }

    const parsedVariants = page.items.map((record) => {
      const parsed = variantSchema.safeParse(record.doc);
      if (!parsed.success || !parsed.data.trackInventory) {
        throw new CmsError("Published stock report data is invalid.", "INTERNAL");
      }
      return { record, variant: parsed.data };
    });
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
      if (items.length > limit) {
        return {
          items: items.slice(0, limit),
          nextCursor: String(offset + index),
        };
      }
    }

    offset += page.items.length;
    if (page.items.length < batchSize) {
      return { items, nextCursor: null };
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

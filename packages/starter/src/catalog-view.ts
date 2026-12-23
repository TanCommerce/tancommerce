import type { CatalogProduct, CatalogVariant } from "tancommerce/catalog";
import { z } from "zod";
import { searchProducts } from "./catalog-search.tsx";

export const catalogSearchSchema = z.object({
  q: z.union([z.string(), z.number()]).transform(String).catch("").default(""),
  category: z.union([z.string(), z.number()]).transform(String).default(""),
  tag: z.union([z.string(), z.number()]).transform(String).default(""),
  page: z
    .union([
      z.number(),
      z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number),
    ])
    .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
    .optional(),
  order: z
    .enum(["menu-order", "title-asc", "title-desc", "price-asc", "price-desc", "rating"])
    .optional(),
});

type Category = { id: string; name: string };
export type CatalogOrder =
  | "menu-order"
  | "title-asc"
  | "title-desc"
  | "price-asc"
  | "price-desc"
  | "rating";

export function stockLabel(
  variant: Pick<CatalogVariant, "inStock" | "stockDisplay" | "onBackorder">,
  options: { showBackorderStatus?: boolean } = {},
) {
  if (!variant.inStock) {
    return "Out of stock";
  }
  if (options.showBackorderStatus && variant.onBackorder) {
    return "On backorder";
  }
  if (!variant.stockDisplay) {
    return "In stock";
  }
  return variant.stockDisplay.low
    ? `Only ${variant.stockDisplay.quantity} left in stock`
    : `${variant.stockDisplay.quantity} in stock`;
}

type CatalogPage = {
  items: Array<CatalogProduct>;
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};
type CatalogApi = {
  readCatalog: (options?: {
    categoryId?: string;
    tagId?: string;
  }) => Promise<Array<CatalogProduct>>;
  readCatalogCategories?: () => Promise<Array<Category>>;
  readCatalogTags?: () => Promise<Array<Category>>;
  browseCatalog?: (options: {
    page: number;
    pageSize: number;
    order: CatalogOrder;
    search?: string;
    categoryId?: string;
    tagId?: string;
  }) => Promise<CatalogPage>;
};

function isUnsupportedCatalogOrderValue(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  return "message" in error && error.message === "Unsupported catalog ordering";
}

function isUnsupportedCatalogOrdering(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  if ("code" in error && error.code === "CATALOG_PRICE_ORDERING_UNSUPPORTED") {
    return true;
  }
  return isUnsupportedCatalogOrderValue(error);
}

/** Keep older released catalog packages usable and fail closed for unsupported filters. */
export async function readCatalogView(
  api: CatalogApi,
  {
    q,
    category,
    tag = "",
    page,
    order,
  }: { q: string; category: string; tag?: string; page?: number; order?: CatalogOrder },
  pageSize = 12,
) {
  const tagsAvailable = Boolean(api.readCatalogTags);
  const [categories, tags] = await Promise.all([
    api.readCatalogCategories?.() ?? Promise.resolve([]),
    api.readCatalogTags?.() ?? Promise.resolve([]),
  ]);
  if (tag && !tagsAvailable) {
    return {
      catalog: [],
      categories,
      tags,
      tagsAvailable,
      products: [],
      pagination: null,
      unavailable: true,
    };
  }
  if (api.browseCatalog) {
    try {
      const { items: products, ...pagination } = await api.browseCatalog({
        page: page ?? 1,
        pageSize,
        order: order ?? "menu-order",
        search: q,
        ...(category ? { categoryId: category } : null),
        ...(tag ? { tagId: tag } : null),
      });
      return {
        catalog: products,
        categories,
        tags,
        tagsAvailable,
        products,
        pagination,
        unavailable: false,
      };
    } catch (error) {
      if (order === undefined && isUnsupportedCatalogOrderValue(error)) {
        const { items: products, ...pagination } = await api.browseCatalog({
          page: page ?? 1,
          pageSize,
          order: "title-asc",
          search: q,
          ...(category ? { categoryId: category } : null),
          ...(tag ? { tagId: tag } : null),
        });
        return {
          catalog: products,
          categories,
          tags,
          tagsAvailable,
          products,
          pagination,
          unavailable: false,
        };
      }
      if (
        (!order?.startsWith("price-") && order !== "menu-order" && order !== "rating") ||
        !isUnsupportedCatalogOrdering(error)
      ) {
        throw error;
      }
      return {
        catalog: await api.readCatalog(),
        categories,
        tags,
        tagsAvailable,
        products: [],
        pagination: null,
        unavailable: true,
      };
    }
  }
  const catalog = await api.readCatalog();
  if (page !== undefined || order !== undefined) {
    return {
      catalog,
      categories,
      tags,
      tagsAvailable,
      products: [],
      pagination: null,
      unavailable: true,
    };
  }
  let matching = catalog;
  if (category || tag) {
    const validCategory =
      !category || (api.readCatalogCategories && categories.some(({ id }) => id === category));
    const validTag = !tag || tags.some(({ id }) => id === tag);
    matching =
      validCategory && validTag
        ? await api.readCatalog({
            ...(category ? { categoryId: category } : null),
            ...(tag ? { tagId: tag } : null),
          })
        : [];
  }
  return {
    catalog,
    categories,
    tags,
    tagsAvailable,
    products: searchProducts(matching, q),
    pagination: null,
    unavailable: false,
  };
}

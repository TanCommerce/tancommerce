import type {
  CatalogAttributeCounts,
  CatalogFilters,
  CatalogProduct,
  CatalogTaxonomyOptions,
  CatalogVariant,
} from "tancommerce/catalog";
import { z } from "zod";
import { searchProducts } from "./catalog-search.tsx";
import {
  catalogAvailabilityStatuses,
  catalogFilterCurrencies,
  catalogPriceMinorUnits,
} from "./catalog-filter-state.ts";
import type { CatalogFilterSearch } from "./catalog-filter-state.ts";
import type { CatalogTaxonomySelection } from "./catalog-taxonomy-state.ts";

const taxonomyId = z.union([z.string().min(1), z.number().int().transform(String)]);
const taxonomySelection = z
  .union([taxonomyId, z.array(taxonomyId)])
  .transform((value) => (typeof value === "string" ? [value] : value));

export const catalogSearchSchema = z
  .object({
    categoryIds: taxonomySelection.optional(),
    tagIds: taxonomySelection.optional(),
    attributeTermIds: taxonomySelection.refine((ids) => ids.length <= 100).optional(),
    currency: z.union([z.enum(catalogFilterCurrencies), z.literal("")]).optional(),
    minPrice: z.string().optional(),
    maxPrice: z.string().optional(),
    availability: z
      .union([
        z.enum(["purchasable", "unavailable", ...catalogAvailabilityStatuses, ""]),
        z.array(z.enum(catalogAvailabilityStatuses)).min(1),
      ])
      .transform((value) => (Array.isArray(value) ? [...new Set(value)] : value))
      .optional(),
    rating: z.enum(["1", "2", "3", "4", "5", ""]).optional(),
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
      .enum([
        "menu-order",
        "title-asc",
        "title-desc",
        "price-asc",
        "price-desc",
        "rating",
        "date-desc",
        "relevance",
        "popularity",
        "",
      ])
      .transform((value) => value || undefined)
      .optional(),
  })
  .superRefine((data, context) => {
    const min = data.minPrice
      ? catalogPriceMinorUnits(data.minPrice, data.currency ?? "")
      : undefined;
    const max = data.maxPrice
      ? catalogPriceMinorUnits(data.maxPrice, data.currency ?? "")
      : undefined;
    if (
      (data.minPrice && min === undefined) ||
      (data.maxPrice && max === undefined) ||
      ((data.minPrice || data.maxPrice) && !data.currency) ||
      (min !== undefined && max !== undefined && min > max)
    ) {
      context.addIssue({ code: "custom", message: "Choose a currency and valid price bounds." });
    }
  });

type Category = { id: string; name: string; slug?: string | null };
export type CatalogOrder =
  | "menu-order"
  | "title-asc"
  | "title-desc"
  | "price-asc"
  | "price-desc"
  | "rating"
  | "date-desc"
  | "relevance"
  | "popularity";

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
  catalogAttributeCountVersion?: number;
  readCatalogAttributeCounts?: (
    options: CatalogTaxonomyOptions & { filters?: CatalogFilters },
  ) => Promise<Array<CatalogAttributeCounts>>;
  catalogAttributeVersion?: number;
  readCatalogAttributes?: () => Promise<
    Array<{ id: string; name: string; terms: Array<{ id: string; name: string }> }>
  >;
  catalogRelevanceVersion?: number;
  catalogFilterVersion?: number;
  catalogTaxonomyVersion?: number;
  readCatalog: (options?: {
    includeBundles?: boolean;
    categoryId?: string;
    tagId?: string;
  }) => Promise<Array<CatalogProduct>>;
  readCatalogCategories?: () => Promise<Array<Category>>;
  readCatalogTags?: () => Promise<Array<Category>>;
  browseCatalog?: (options: {
    includeBundles?: boolean;
    page: number;
    pageSize: number;
    order: CatalogOrder;
    search?: string;
    categoryId?: string;
    tagId?: string;
    categoryIds?: ReadonlyArray<string>;
    tagIds?: ReadonlyArray<string>;
    attributeTermIds?: ReadonlyArray<string>;
    filters?: {
      price?: { currency: string; minAmount?: number; maxAmount?: number };
      availability?:
        | "purchasable"
        | "unavailable"
        | "in-stock"
        | "out-of-stock"
        | "on-backorder"
        | ReadonlyArray<(typeof catalogAvailabilityStatuses)[number]>;
      minRating?: number;
    };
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
    categoryIds,
    tagIds,
    attributeTermIds,
    ...filterSearch
  }: {
    q: string;
    category: string;
    tag?: string;
    page?: number;
    order?: CatalogOrder;
  } & CatalogFilterSearch &
    CatalogTaxonomySelection,
  pageSize = 12,
  includeAttributeCounts = false,
  includeBundles = false,
) {
  const readAll = () =>
    includeBundles ? api.readCatalog({ includeBundles: true }) : api.readCatalog();
  const multiSelectAvailable = api.catalogTaxonomyVersion === 1 && Boolean(api.browseCatalog);
  const hasMultiSelection = Boolean(categoryIds?.length || tagIds?.length);
  const attributesAvailable =
    api.catalogAttributeVersion === 1 && Boolean(api.readCatalogAttributes && api.browseCatalog);
  const filtersAvailable =
    (api.catalogFilterVersion === 1 || api.catalogFilterVersion === 2) &&
    Boolean(api.browseCatalog);
  const stockMultiSelectAvailable = api.catalogFilterVersion === 2 && Boolean(api.browseCatalog);
  const { currency, minPrice, maxPrice, availability, rating } = filterSearch;
  const minAmount = minPrice ? catalogPriceMinorUnits(minPrice, currency ?? "") : undefined;
  const maxAmount = maxPrice ? catalogPriceMinorUnits(maxPrice, currency ?? "") : undefined;
  const filters = {
    ...(currency && (minAmount !== undefined || maxAmount !== undefined)
      ? { price: { currency, minAmount, maxAmount } }
      : null),
    ...(availability ? { availability } : null),
    ...(rating ? { minRating: Number(rating) } : null),
  };
  const attributes: Array<{
    id: string;
    name: string;
    terms: Array<{ id: string; name: string; count?: number }>;
  }> = attributesAvailable
    ? includeAttributeCounts &&
      api.catalogAttributeCountVersion === 1 &&
      api.readCatalogAttributeCounts
      ? await api.readCatalogAttributeCounts({
          search: q,
          ...(category ? { categoryId: category } : null),
          ...(tag ? { tagId: tag } : null),
          ...(categoryIds?.length ? { categoryIds } : null),
          ...(tagIds?.length ? { tagIds } : null),
          ...(attributeTermIds?.length ? { attributeTermIds } : null),
          ...(Object.keys(filters).length ? { filters } : null),
        })
      : ((await api.readCatalogAttributes?.()) ?? [])
    : [];
  const hasFilters = Object.keys(filters).length > 0;
  const hasNewAvailability =
    Array.isArray(availability) ||
    availability === "in-stock" ||
    availability === "out-of-stock" ||
    availability === "on-backorder";
  const tagsAvailable = Boolean(api.readCatalogTags);
  const [categories, tags] = await Promise.all([
    api.readCatalogCategories?.() ?? Promise.resolve([]),
    api.readCatalogTags?.() ?? Promise.resolve([]),
  ]);
  if (
    (hasFilters && !filtersAvailable) ||
    (hasNewAvailability && !stockMultiSelectAvailable) ||
    (hasMultiSelection && !multiSelectAvailable) ||
    (Boolean(attributeTermIds?.length) && !attributesAvailable) ||
    (tag && !tagsAvailable)
  ) {
    return {
      catalog:
        (hasFilters && !filtersAvailable) || (hasMultiSelection && !multiSelectAvailable)
          ? await readAll()
          : [],
      categories,
      attributes,
      attributesAvailable,
      tags,
      tagsAvailable,
      filtersAvailable,
      stockMultiSelectAvailable,
      multiSelectAvailable,
      products: [],
      pagination: null,
      unavailable: true,
    };
  }
  if (api.browseCatalog) {
    try {
      const { items: products, ...pagination } = await api.browseCatalog({
        ...(includeBundles ? { includeBundles: true } : null),
        page: page ?? 1,
        pageSize,
        order:
          order ?? (q.trim() && api.catalogRelevanceVersion === 1 ? "relevance" : "menu-order"),
        search: q,
        ...(category ? { categoryId: category } : null),
        ...(tag ? { tagId: tag } : null),
        ...(categoryIds?.length ? { categoryIds } : null),
        ...(tagIds?.length ? { tagIds } : null),
        ...(attributeTermIds?.length ? { attributeTermIds } : null),
        ...(hasFilters ? { filters } : null),
      });
      return {
        catalog: products,
        categories,
        attributes,
        attributesAvailable,
        tags,
        tagsAvailable,
        filtersAvailable,
        stockMultiSelectAvailable,
        multiSelectAvailable,
        products,
        pagination,
        unavailable: false,
      };
    } catch (error) {
      if (order === undefined && isUnsupportedCatalogOrderValue(error)) {
        const { items: products, ...pagination } = await api.browseCatalog({
          ...(includeBundles ? { includeBundles: true } : null),
          page: page ?? 1,
          pageSize,
          order: "title-asc",
          search: q,
          ...(category ? { categoryId: category } : null),
          ...(tag ? { tagId: tag } : null),
          ...(categoryIds?.length ? { categoryIds } : null),
          ...(tagIds?.length ? { tagIds } : null),
          ...(attributeTermIds?.length ? { attributeTermIds } : null),
          ...(hasFilters ? { filters } : null),
        });
        return {
          catalog: products,
          categories,
          attributes,
          attributesAvailable,
          tags,
          tagsAvailable,
          filtersAvailable,
          stockMultiSelectAvailable,
          multiSelectAvailable,
          products,
          pagination,
          unavailable: false,
        };
      }
      if (
        (!order?.startsWith("price-") &&
          order !== "menu-order" &&
          order !== "rating" &&
          order !== "date-desc" &&
          order !== "relevance" &&
          order !== "popularity") ||
        !isUnsupportedCatalogOrdering(error)
      ) {
        throw error;
      }
      return {
        catalog: await readAll(),
        categories,
        attributes,
        attributesAvailable,
        tags,
        tagsAvailable,
        filtersAvailable,
        stockMultiSelectAvailable,
        multiSelectAvailable,
        products: [],
        pagination: null,
        unavailable: true,
      };
    }
  }
  const catalog = await readAll();
  if (page !== undefined || order !== undefined) {
    return {
      catalog,
      categories,
      attributes,
      attributesAvailable,
      tags,
      tagsAvailable,
      filtersAvailable,
      stockMultiSelectAvailable,
      multiSelectAvailable,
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
            ...(includeBundles ? { includeBundles: true } : null),
            ...(category ? { categoryId: category } : null),
            ...(tag ? { tagId: tag } : null),
          })
        : [];
  }
  return {
    catalog,
    categories,
    attributes,
    attributesAvailable,
    tags,
    tagsAvailable,
    filtersAvailable,
    stockMultiSelectAvailable,
    multiSelectAvailable,
    products: searchProducts(matching, q),
    pagination: null,
    unavailable: false,
  };
}

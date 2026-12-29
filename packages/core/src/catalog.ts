import { loadStorePlaceholderImage } from "./placeholder-image.ts";
import { activeSalePrice, saleMetadataDates } from "./sale-pricing.ts";
import type { ReadResult } from "@tanstack/cms-core";
import { getAs, listAs, publicContext, systemContext } from "@tanstack/cms-core/server";
import { catalogSearchRank, catalogSearchTerms, matchesCatalogSearch } from "./catalog-search.ts";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { resolveVariationStock } from "./variation-stock.ts";
import { catalogDateTimestamp } from "./catalog-date.ts";
import { readCatalogPopularity } from "./catalog-popularity.ts";
import { loadStoreCatalogPageSize } from "./catalog-page-size.ts";
import {
  catalogCurrencies,
  productBrandCollection,
  productCategoryCollection,
  productAttributeCollection,
  productAttributeTermCollection,
  productCatalogVisibilities,
  productCollection,
  productTagCollection,
  productVariantCollection,
  reviewCollection,
} from "./collections/index.ts";
import type { Money } from "./money.ts";
import type { TaxPriceSuffix } from "./tax-display.ts";
import { safeExternalUrl } from "./external-product.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";
import { loadStoreStockDisplaySettings } from "./stock-display.ts";
import {
  loadStoreProductReviewSettings,
  productReviewsEnabledFromDocument,
} from "./review-settings.ts";
import { loadStoreStockAlertSettings } from "./stock-alert-settings.ts";

export interface CatalogVariant {
  id: string;
  sku: string;
  /** Variation media is included on product detail reads. */
  image?: string;
  galleryImages?: Array<string>;
  /** Variant-level manufacturer part number, when configured. */
  mpn?: string;
  price: Money;
  /** Merchant-authored prices in currencies other than the default variant currency. */
  additionalCurrencyPrices?: Array<Money>;
  /** Optional host-computed tax suffix for this displayed price. */
  taxPriceSuffix?: TaxPriceSuffix;
  regularPrice?: Money;
  onSale?: true;
  /** Active sale boundaries as ISO 8601 timestamps, when configured. */
  saleDates?: { start?: string; end?: string };
  inStock: boolean;
  /** Present for untracked products configured as available on backorder. */
  onBackorder?: true;
  /** Present only when the merchant's public stock format permits showing a quantity. */
  stockDisplay?: { quantity: number; low: boolean };
}

export interface CatalogProduct {
  id: string;
  /** Public product type, used by storefront integrations to avoid ambiguous price metadata. */
  productType?: "simple" | "variable" | "grouped" | "external" | "bundle";
  title: string;
  description: string;
  shortDescription?: string;
  featured?: true;
  image: string | null;
  /** Store fallback for display only, kept separate from the product image. */
  placeholderImage?: string;
  /** Additional public product images, in merchant-defined order. */
  galleryImages?: Array<string>;
  /** Published brand name when exactly one brand is assigned. */
  brand?: string;
  /** Parent SKU for variable products, when configured. */
  sku?: string;
  /** Product-level manufacturer part number, when configured. */
  mpn?: string;
  variants: Array<CatalogVariant>;
  /** Omitted when enabled to preserve the default for older catalog clients. */
  reviewsEnabled?: boolean;
  ratingSummary?: { averageRating: number; count: number };
  groupedChildren?: Array<{
    id: string;
    title: string;
    description: string;
    image: string | null;
    mpn?: string;
    variants: Array<CatalogVariant>;
  }>;
  external?: {
    url: string | null;
    label: string;
    price?: Money;
    taxPriceSuffix?: TaxPriceSuffix;
    regularPrice?: Money;
    onSale?: true;
    saleDates?: { start?: string; end?: string };
  };
}

export interface CatalogTag {
  id: string;
  name: string;
  slug: string | null;
}

export interface CatalogCategory {
  id: string;
  name: string;
  slug: string | null;
  parentId: string | null;
}

export interface CatalogAttribute {
  id: string;
  name: string;
  terms: Array<{ id: string; name: string }>;
}

export const catalogAttributeVersion = 1;

function compareAttributeNames(a: { name: string; id: string }, b: { name: string; id: string }) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/** Read published global attributes and their published values. */
export async function readCatalogAttributes(): Promise<Array<CatalogAttribute>> {
  const [attributes, terms] = await Promise.all([
    listPublished(productAttributeCollection.name),
    listPublished(productAttributeTermCollection.name),
  ]);
  const links = await readProtectedCatalogFields(productAttributeTermCollection.name, terms);
  const values = new Map<string, Array<{ id: string; name: string }>>();
  for (const { id, doc } of terms) {
    const attribute = links.get(id)?.attribute;
    if (typeof attribute !== "string" || typeof doc.name !== "string") {
      continue;
    }
    values.set(attribute, [...(values.get(attribute) ?? []), { id, name: doc.name }]);
  }
  return attributes
    .flatMap(({ id, doc }) =>
      typeof doc.name === "string"
        ? [{ id, name: doc.name, terms: (values.get(id) ?? []).sort(compareAttributeNames) }]
        : [],
    )
    .sort(compareAttributeNames);
}

/** Read published descriptive values without adding them to variation choices. */
export async function readCatalogProductDescriptiveAttributes(
  productId: string,
): Promise<Array<CatalogAttribute>> {
  if (!productId) {
    return [];
  }
  const product = await getAs(publicContext(), {
    collection: productCollection.name,
    id: productId,
    populate: false,
  });
  if (!product || product.doc.published !== true || product.doc.productType !== "variable") {
    return [];
  }
  const fields = (await readProtectedCatalogFields(productCollection.name, [product])).get(
    productId,
  );
  const assigned = fields?.descriptiveAttributeTerms;
  if (
    !Array.isArray(assigned) ||
    assigned.length > 1000 ||
    !assigned.every((term): term is string => typeof term === "string") ||
    new Set(assigned).size !== assigned.length
  ) {
    return [];
  }
  if (!assigned.length) {
    return [];
  }
  const attributes = await readCatalogAttributes();
  const byTerm = new Map(
    attributes.flatMap((attribute) =>
      attribute.terms.map((term) => [term.id, { attribute, term }] as const),
    ),
  );
  const selected = new Map<string, CatalogAttribute>();
  for (const id of assigned) {
    const match = byTerm.get(id);
    if (!match) {
      return [];
    }
    const group: CatalogAttribute = selected.get(match.attribute.id) ?? {
      ...match.attribute,
      terms: [],
    };
    group.terms.push(match.term);
    selected.set(group.id, group);
  }
  return [...selected.values()];
}

export interface CatalogProductReview {
  id: string;
  title?: string;
  body: string;
  merchantReply?: string;
  rating?: number;
  verifiedBuyer?: true;
  submittedAt?: string;
}

type CatalogReviewStars = 1 | 2 | 3 | 4 | 5;

function isCatalogReviewRating(value: unknown): value is CatalogReviewStars {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}

export interface CatalogProductReviewPage {
  items: Array<CatalogProductReview>;
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  ratingSummary?: {
    averageRating: number;
    count: number;
    distribution: Record<CatalogReviewStars, number>;
  };
  reviewsEnabled?: boolean;
  ratingsEnabled?: boolean;
  ratingRequired?: boolean;
}

type CatalogVisibility = (typeof productCatalogVisibilities)[number];

function parseCatalogVisibility(value: unknown): CatalogVisibility | null {
  if (value === undefined || value === null || value === "") {
    return "visible";
  }
  return productCatalogVisibilities.find((visibility) => visibility === value) ?? null;
}

/** Search an already-authorized catalog without changing its product or variant contents. */
export function searchCatalog(
  products: Array<CatalogProduct>,
  query: string,
): Array<CatalogProduct> {
  const terms = catalogSearchTerms(query);
  return products.filter((product) => matchesCatalogSearch(product, terms));
}

async function listPublished(
  collection: string,
  protectedFields = false,
  productIds?: Array<string>,
) {
  const context = protectedFields
    ? systemContext("Resolve published variant fields for the public catalog", { mode: "live" })
    : publicContext();
  const records: Array<ReadResult> = [];
  let cursor: string | undefined;
  do {
    const page = await listAs(context, {
      collection,
      cursor,
      populate: false,
      limit: 100,
      ...(productIds ? { where: { product: { in: productIds } } } : null),
    });
    records.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return records;
}

// Only read protected fields for IDs already visible to public callers.
async function readProtectedCatalogFields(
  collection: string,
  rows: ReadonlyArray<Pick<ReadResult, "id">>,
) {
  const context = systemContext("Resolve protected fields for published catalog records", {
    mode: "live",
  });
  const links = new Map<string, ReadResult["doc"]>();
  for (let offset = 0; offset < rows.length; offset += 32) {
    const records = await Promise.all(
      rows
        .slice(offset, offset + 32)
        .map(({ id }) => getAs(context, { collection, id, populate: false })),
    );
    for (const record of records) {
      if (record?.doc.published === true) {
        links.set(record.id, record.doc);
      }
    }
  }
  return links;
}

/** Read categories through the same public CMS boundary as the catalog. */
export async function readCatalogCategories(): Promise<Array<CatalogCategory>> {
  const categories = await listPublished(productCategoryCollection.name);
  const visibleIds = new Set(categories.map((category) => category.id));
  const links = await readProtectedCatalogFields(productCategoryCollection.name, categories);
  return categories
    .flatMap(({ id, doc }) =>
      typeof doc.name === "string"
        ? [
            {
              id,
              name: doc.name,
              slug: typeof doc.slug === "string" && doc.slug ? doc.slug : null,
              parentId: (() => {
                const parent = links.get(id)?.parent;
                return typeof parent === "string" && visibleIds.has(parent) ? parent : null;
              })(),
            },
          ]
        : [],
    )
    .sort((left, right) => {
      const leftName = left.name.toLowerCase();
      const rightName = right.name.toLowerCase();
      if (leftName !== rightName) {
        return leftName < rightName ? -1 : 1;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

/** Read only published tags through the public CMS boundary. */
export async function readCatalogTags(): Promise<Array<CatalogTag>> {
  const tags = await listPublished(productTagCollection.name);
  return tags
    .flatMap(({ id, doc }) =>
      typeof doc.name === "string"
        ? [{ id, name: doc.name, slug: typeof doc.slug === "string" && doc.slug ? doc.slug : null }]
        : [],
    )
    .sort((left, right) => {
      const a = left.name.toLowerCase();
      const b = right.name.toLowerCase();
      if (a !== b) {
        return a < b ? -1 : 1;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

export const catalogTaxonomyVersion = 1;

export interface CatalogTaxonomyOptions {
  /** Opt in only when the host provides a bundle configuration and purchase flow. */
  includeBundles?: boolean;
  search?: string;
  categoryId?: string;
  categoryIds?: ReadonlyArray<string>;
  tagId?: string;
  tagIds?: ReadonlyArray<string>;
  /** Published values are ORed within an attribute and ANDed across attributes. */
  attributeTermIds?: ReadonlyArray<string>;
}

/** Read the published catalog using the host application's registered CMS instance. */
export async function readCatalog(
  options: CatalogTaxonomyOptions = {},
): Promise<Array<CatalogProduct>> {
  return (await readCatalogSelection(options)).catalog;
}

/** Read one public catalog product without loading unrelated products or variants. */
export async function readCatalogProduct(
  id: string,
  options: { includeBundles?: boolean } = {},
): Promise<CatalogProduct | null> {
  if (!id) {
    return null;
  }
  return (
    (await readCatalogSelection({ includeRatings: true, includeBrand: true, ...options }, id))
      .catalog[0] ?? null
  );
}

export interface CatalogProductLinks {
  upsells: Array<CatalogProduct>;
  crossSells: Array<CatalogProduct>;
}

async function readVisibleLinkedProduct(id: string, hideOutOfStock: boolean) {
  const row = await getAs(publicContext(), {
    collection: productCollection.name,
    id,
    populate: false,
  });
  const visibility = row && parseCatalogVisibility(row.doc.catalogVisibility);
  if (visibility !== "visible" && visibility !== "catalog") {
    return null;
  }
  const product = (await readCatalogSelection({}, id)).catalog[0];
  if (!product) {
    return null;
  }
  if (
    hideOutOfStock &&
    !product.external &&
    !product.variants.some(({ inStock }) => inStock) &&
    !product.groupedChildren?.some((child) => child.variants.some(({ inStock }) => inStock))
  ) {
    return null;
  }
  return product;
}

/** Resolve merchant-selected links without exposing unpublished or catalog-hidden products. */
export async function readCatalogProductLinks(id: string): Promise<CatalogProductLinks> {
  const empty = { upsells: [], crossSells: [] };
  if (!id) {
    return empty;
  }
  const source = await getAs(publicContext(), {
    collection: productCollection.name,
    id,
    populate: false,
  });
  if (!source) {
    return empty;
  }
  const links = (await readProtectedCatalogFields(productCollection.name, [source])).get(id);
  const ids = (value: unknown) =>
    Array.isArray(value)
      ? [
          ...new Set(
            value.filter((item): item is string => typeof item === "string" && item !== id),
          ),
        ].slice(0, 100)
      : [];
  const upsells = ids(links?.upsells);
  const crossSells = ids(links?.crossSells);
  const allIds = [...new Set([...upsells, ...crossSells])];
  if (!allIds.length) {
    return empty;
  }
  const { hideOutOfStock } = await loadStoreStockDisplaySettings();
  const products = new Map<string, CatalogProduct>();
  for (let offset = 0; offset < allIds.length; offset += 8) {
    const batch = await Promise.all(
      allIds.slice(offset, offset + 8).map((key) => readVisibleLinkedProduct(key, hideOutOfStock)),
    );
    for (const product of batch) {
      if (product) {
        products.set(product.id, product);
      }
    }
  }
  const select = (keys: Array<string>) =>
    keys.flatMap((key) => {
      const product = products.get(key);
      return product ? [product] : [];
    });
  return { upsells: select(upsells), crossSells: select(crossSells) };
}

function catalogRelationIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [],
  );
}

/** Read catalog-visible products sharing a category or tag with the source. */
export async function readCatalogRelatedProducts(
  id: string,
  limit = 5,
): Promise<Array<CatalogProduct>> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("Related product limit must be a whole number from 1 to 100");
  }
  if (!id) {
    return [];
  }
  const source = await getAs(publicContext(), {
    collection: productCollection.name,
    id,
    populate: false,
  });
  if (!source) {
    return [];
  }
  const sourceDoc = (await readProtectedCatalogFields(productCollection.name, [source])).get(id);
  const categories = catalogRelationIds(sourceDoc?.categories);
  const tags = catalogRelationIds(sourceDoc?.tags);
  if (!categories.size && !tags.size) {
    return [];
  }
  const excluded = catalogRelationIds(sourceDoc?.upsells);
  excluded.add(id);
  const candidates = (await readCatalogSelection({})).catalog.filter(
    (product) => !excluded.has(product.id),
  );
  const fields = await readProtectedCatalogFields(productCollection.name, candidates);
  return candidates
    .filter((product) => {
      const doc = fields.get(product.id);
      return (
        [...catalogRelationIds(doc?.categories)].some((key) => categories.has(key)) ||
        [...catalogRelationIds(doc?.tags)].some((key) => tags.has(key))
      );
    })
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, limit);
}

/** Read only published, approved review content for a published product. */
export async function readCatalogProductReviews(
  productId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<CatalogProductReviewPage> {
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 10;
  const offset = (page - 1) * pageSize;
  if (
    !productId ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isSafeInteger(offset)
  ) {
    throw new RangeError("Product review page and pageSize are outside their supported range");
  }

  const product = await getAs(publicContext(), {
    collection: productCollection.name,
    id: productId,
    populate: false,
  });
  if (!product) {
    return {
      items: [],
      total: 0,
      page,
      pageSize,
      pageCount: 0,
      reviewsEnabled: false,
      ratingsEnabled: false,
      ratingRequired: true,
    };
  }
  const productFields = await readProtectedCatalogFields(productCollection.name, [product]);
  const protectedProduct = productFields.get(productId);
  const reviewSettings = await loadStoreProductReviewSettings();
  const reviewsEnabled =
    reviewSettings.enabled &&
    protectedProduct !== undefined &&
    productReviewsEnabledFromDocument(protectedProduct);
  if (!reviewsEnabled) {
    return {
      items: [],
      total: 0,
      page,
      pageSize,
      pageCount: 0,
      reviewsEnabled: false,
      ratingsEnabled: reviewSettings.ratingsEnabled,
      ratingRequired: reviewSettings.ratingRequired,
    };
  }

  const context = systemContext("Read only approved public product review content", {
    mode: "live",
  });
  const records: Array<ReadResult> = [];
  let cursor: string | undefined;
  do {
    const result = await listAs(context, {
      collection: reviewCollection.name,
      cursor,
      limit: 100,
      populate: false,
      sort: { field: "submittedAt", dir: "desc" },
      where: { product: productId, status: "approved" },
    });
    records.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor);

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let ratingCount = 0;
  let ratingTotal = 0;
  const reviews = records.flatMap(({ id, doc }): Array<CatalogProductReview> => {
    if (doc.published !== true || doc.product !== productId || doc.status !== "approved") {
      return [];
    }
    const validRating =
      reviewSettings.ratingsEnabled && isCatalogReviewRating(doc.rating) ? doc.rating : undefined;
    if (validRating !== undefined) {
      distribution[validRating]++;
      ratingCount++;
      ratingTotal += validRating;
    }
    if (typeof doc.body !== "string" || !doc.body.trim()) {
      return [];
    }
    const submittedAt =
      typeof doc.submittedAt === "string" && Number.isFinite(Date.parse(doc.submittedAt))
        ? doc.submittedAt
        : undefined;
    const title = typeof doc.title === "string" && doc.title.trim() ? doc.title.trim() : undefined;
    const merchantReply =
      typeof doc.merchantReply === "string" &&
      doc.merchantReply.trim() &&
      doc.merchantReply.trim().length <= 10_000
        ? doc.merchantReply.trim()
        : undefined;
    return [
      {
        id,
        ...(title ? { title } : null),
        body: doc.body,
        ...(merchantReply ? { merchantReply } : null),
        ...(validRating !== undefined ? { rating: validRating } : null),
        ...(reviewSettings.showVerifiedOwnerLabel && doc.verifiedBuyer === true
          ? { verifiedBuyer: true as const }
          : null),
        ...(submittedAt ? { submittedAt } : null),
      },
    ];
  });
  reviews.sort((left, right) => {
    const dateOrder = (right.submittedAt ?? "").localeCompare(left.submittedAt ?? "");
    return dateOrder || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
  });
  const total = reviews.length;
  const pageCount = Math.ceil(total / pageSize);
  const start = page > pageCount ? total : offset;
  return {
    items: reviews.slice(start, start + pageSize),
    total,
    ...(ratingCount > 0
      ? {
          ratingSummary: {
            averageRating: ratingTotal / ratingCount,
            count: ratingCount,
            distribution,
          },
        }
      : null),
    page,
    pageSize,
    pageCount,
    reviewsEnabled: true,
    ratingsEnabled: reviewSettings.ratingsEnabled,
    ratingRequired: reviewSettings.ratingRequired,
  };
}

function isCatalogTaxonomyIdList(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

function catalogTaxonomyIds(id: string | undefined, ids: ReadonlyArray<string> | undefined) {
  if (ids !== undefined && !isCatalogTaxonomyIdList(ids)) {
    throw new TypeError("Catalog taxonomy IDs must be strings");
  }
  return new Set([...(id === undefined ? [] : [id]), ...(ids ?? [])]);
}

async function readCatalogSelection(
  options: CatalogTaxonomyOptions & {
    includeRatings?: boolean;
    includeBrand?: boolean;
    includeAttributeTerms?: boolean;
  },
  productId?: string,
  includeMenuOrder = false,
): Promise<{
  catalog: Array<CatalogProduct>;
  menuOrderByProductId: Map<string, number>;
  catalogDateByProductId?: Map<string, number>;
  attributeTermsByProductId?: Map<string, Set<string>>;
}> {
  const categoryIds = catalogTaxonomyIds(options.categoryId, options.categoryIds);
  const tagIds = catalogTaxonomyIds(options.tagId, options.tagIds);
  const selectedAttributeTerms = new Map<string, Set<string>>();
  if (options.attributeTermIds?.length) {
    if (options.attributeTermIds.length > 100) {
      throw new RangeError("Select at most 100 catalog attribute values.");
    }
    const requested = new Set(options.attributeTermIds);
    for (const attribute of await readCatalogAttributes()) {
      const selected = new Set(
        attribute.terms.filter(({ id }) => requested.has(id)).map(({ id }) => id),
      );
      if (selected.size) {
        selectedAttributeTerms.set(attribute.id, selected);
        for (const id of selected) {
          requested.delete(id);
        }
      }
    }
    if (requested.size) {
      return { catalog: [], menuOrderByProductId: new Map() };
    }
  }
  let selectedCategories: Set<string> | undefined;
  if (categoryIds.size > 0) {
    const categories = await listPublished(productCategoryCollection.name);
    const publishedIds = new Set(categories.map(({ id }) => id));
    if ([...categoryIds].some((id) => !publishedIds.has(id))) {
      return { catalog: [], menuOrderByProductId: new Map() };
    }
    const links = await readProtectedCatalogFields(productCategoryCollection.name, categories);
    const children = new Map<string, Array<string>>();
    for (const category of categories) {
      const parent = links.get(category.id)?.parent;
      if (typeof parent === "string") {
        const siblings = children.get(parent) ?? [];
        siblings.push(category.id);
        children.set(parent, siblings);
      }
    }
    selectedCategories = new Set(categoryIds);
    const pending = [...categoryIds];
    while (pending.length > 0) {
      const parent = pending.pop();
      for (const child of parent ? (children.get(parent) ?? []) : []) {
        if (!selectedCategories.has(child)) {
          selectedCategories.add(child);
          pending.push(child);
        }
      }
    }
  }
  if (tagIds.size > 0) {
    const tags = await listPublished(productTagCollection.name);
    const publishedIds = new Set(tags.map(({ id }) => id));
    if ([...tagIds].some((id) => !publishedIds.has(id))) {
      return { catalog: [], menuOrderByProductId: new Map() };
    }
  }
  const [stockSettings, stockAlertSettings] = await Promise.all([
    loadStoreStockDisplaySettings(),
    loadStoreStockAlertSettings(),
  ]);
  const selectedProduct = productId
    ? await getAs(publicContext(), {
        collection: productCollection.name,
        id: productId,
        populate: false,
      })
    : undefined;
  if (productId && !selectedProduct) {
    return { catalog: [], menuOrderByProductId: new Map() };
  }
  const [products, allVariants] = selectedProduct
    ? ([[selectedProduct], undefined] as const)
    : await Promise.all([
        listPublished(productCollection.name),
        listPublished(productVariantCollection.name, true),
      ]);
  const storeReviewsEnabled = options.includeRatings
    ? (await loadStoreProductReviewSettings()).enabled
    : false;
  const needsRelations = selectedCategories || tagIds.size > 0 || selectedAttributeTerms.size > 0;
  const protectedProducts =
    needsRelations ||
    includeMenuOrder ||
    options.includeRatings ||
    options.includeBrand ||
    options.includeAttributeTerms
      ? products
      : products.filter(
          ({ doc }) =>
            doc.productType === "external" ||
            doc.productType === "grouped" ||
            doc.productType === "variable",
        );
  const productLinks = protectedProducts.length
    ? await readProtectedCatalogFields(productCollection.name, protectedProducts)
    : undefined;

  const publicProducts = new Map(products.map(({ id, doc }) => [id, doc]));
  const productRows = new Map(products.map((row) => [row.id, row]));

  if (productId && selectedProduct?.doc.productType === "grouped") {
    const children = productLinks?.get(productId)?.groupedProducts;
    if (Array.isArray(children)) {
      const ids = [...new Set(children.filter((id): id is string => typeof id === "string"))];
      for (let offset = 0; offset < ids.length; offset += 32) {
        const rows = await Promise.all(
          ids
            .slice(offset, offset + 32)
            .map((id) =>
              getAs(publicContext(), { collection: productCollection.name, id, populate: false }),
            ),
        );
        for (const row of rows) {
          if (row) {
            publicProducts.set(row.id, row.doc);
            productRows.set(row.id, row);
          }
        }
      }
    }
  }

  const variants: Array<ReadResult> = [];
  if (productId) {
    const ids = [...publicProducts.keys()];
    for (let offset = 0; offset < ids.length; offset += 100) {
      variants.push(
        ...(await listPublished(
          productVariantCollection.name,
          true,
          ids.slice(offset, offset + 100),
        )),
      );
    }
  } else {
    variants.push(...(allVariants ?? []));
  }

  const variantProductIds = Array.from(
    new Set(variants.flatMap(({ doc }) => (typeof doc.product === "string" ? [doc.product] : []))),
  );
  const productsWithVariants = variantProductIds.flatMap((id) => {
    const row = productRows.get(id);
    return row ? [row] : [];
  });
  const productBackorderSettings = new Map(productLinks ?? []);
  const productsMissingBackorderSettings = productsWithVariants.filter(
    ({ id }) => !productBackorderSettings.has(id),
  );
  if (productsMissingBackorderSettings.length > 0) {
    const settings = await readProtectedCatalogFields(
      productCollection.name,
      productsMissingBackorderSettings,
    );
    for (const [id, doc] of settings) {
      productBackorderSettings.set(id, doc);
    }
  }

  const hasSalePrice =
    variants.some(({ doc }) => doc.salePriceEnabled === true) ||
    products.some(
      ({ id, doc }) =>
        doc.productType === "external" && productLinks?.get(id)?.externalSalePriceEnabled === true,
    );
  const timeZone = hasSalePrice ? await loadStoreTimeZone() : "UTC";
  const now = Date.now();
  const variantsByProduct = new Map<string, Array<CatalogVariant>>();
  for (const row of variants) {
    const base = parseCatalogVariant(row, {
      now,
      timeZone,
      outOfStockThreshold: stockAlertSettings.outOfStockThreshold,
      productBackorders:
        typeof row.doc.product === "string"
          ? productBackorderSettings.get(row.doc.product)?.backorders
          : undefined,
    });
    const variantProductId = typeof row.doc.product === "string" ? row.doc.product : "";
    const productDoc = productBackorderSettings.get(variantProductId);
    const parsed =
      base && productDoc
        ? resolveVariationStock(
            base,
            row.doc,
            { id: variantProductId, doc: productDoc },
            stockAlertSettings.outOfStockThreshold,
          )
        : null;
    if (!parsed) {
      continue;
    }

    const { id, product, sku, amount, currency, inStock } = parsed;
    const saleDates = parsed.onSale
      ? saleMetadataDates({ startsOn: row.doc.saleStartsOn, endsOn: row.doc.saleEndsOn, timeZone })
      : {};
    const variationImages =
      productId === product && Array.isArray(row.doc.galleryImages)
        ? row.doc.galleryImages.flatMap((entry: unknown) =>
            entry &&
            typeof entry === "object" &&
            "image" in entry &&
            typeof entry.image === "string" &&
            entry.image.trim()
              ? [entry.image]
              : [],
          )
        : [];
    const variant = {
      id,
      sku,
      ...(productId === product && typeof row.doc.image === "string" && row.doc.image.trim()
        ? { image: row.doc.image }
        : null),
      ...(variationImages.length ? { galleryImages: variationImages } : null),
      ...(typeof row.doc.mpn === "string" && row.doc.mpn ? { mpn: row.doc.mpn } : null),
      price: { currency, amount },
      ...(parsed.additionalCurrencyPrices.length > 0
        ? { additionalCurrencyPrices: parsed.additionalCurrencyPrices }
        : null),
      ...(parsed.onSale
        ? {
            regularPrice: { currency, amount: parsed.regularAmount },
            onSale: true as const,
            ...(saleDates.start || saleDates.end ? { saleDates } : null),
          }
        : null),
      inStock,
      ...(parsed.onBackorder ? { onBackorder: true as const } : null),
      ...(parsed.trackInventory &&
      inStock &&
      stockSettings.stockDisplayFormat !== "no_amount" &&
      (stockSettings.stockDisplayFormat === "always" ||
        parsed.inventory <= stockSettings.lowStockThreshold)
        ? {
            stockDisplay: {
              quantity: parsed.inventory,
              low: stockSettings.stockDisplayFormat === "low_amount",
            },
          }
        : null),
    };
    const siblings = variantsByProduct.get(product);
    if (siblings) {
      siblings.push(variant);
    } else {
      variantsByProduct.set(product, [variant]);
    }
  }

  const brands = new Map<string, string>();
  if (options.includeBrand && productId) {
    const ids = productLinks?.get(productId)?.brands;
    if (Array.isArray(ids) && ids.length === 1 && typeof ids[0] === "string") {
      const brand = await getAs(publicContext(), {
        collection: productBrandCollection.name,
        id: ids[0],
        populate: false,
      });
      if (
        brand?.doc.published === true &&
        typeof brand.doc.name === "string" &&
        brand.doc.name.trim()
      ) {
        brands.set(productId, brand.doc.name.trim());
      }
    }
  }

  const catalog = products.flatMap<CatalogProduct>(({ id, doc }) => {
    // Bundle-aware hosts must route purchases through the bundle operation.
    if (doc.productType === "bundle" && !options.includeBundles) {
      return [];
    }
    const visibility = parseCatalogVisibility(doc.catalogVisibility);
    const searchRequested = typeof options.search === "string" && options.search.trim() !== "";
    if (
      !visibility ||
      (productId === undefined &&
        (visibility === "hidden" ||
          (searchRequested && visibility === "catalog") ||
          (!searchRequested && visibility === "search")))
    ) {
      return [];
    }
    const variants = variantsByProduct.get(id);
    const protectedDoc = productLinks?.get(id);
    const galleryImages =
      productId === id && Array.isArray(doc.galleryImages)
        ? doc.galleryImages.flatMap((entry: unknown) =>
            entry &&
            typeof entry === "object" &&
            "image" in entry &&
            typeof entry.image === "string" &&
            entry.image.trim()
              ? [entry.image]
              : [],
          )
        : [];
    const galleryProjection = galleryImages.length ? { galleryImages } : {};
    const attributeTerms = new Set(
      Array.isArray(protectedDoc?.attributeTerms)
        ? protectedDoc.attributeTerms.filter((value): value is string => typeof value === "string")
        : [],
    );
    if (
      [...selectedAttributeTerms.values()].some(
        (selected) => ![...selected].some((term) => attributeTerms.has(term)),
      )
    ) {
      return [];
    }
    const brand = brands.get(id);
    const brandProjection = brand ? { brand } : {};
    if (
      productId === undefined &&
      stockSettings.hideOutOfStock &&
      !productHasPublicStock(doc, id, variantsByProduct, publicProducts, productLinks)
    ) {
      return [];
    }
    const reviewsEnabled =
      options.includeRatings &&
      storeReviewsEnabled &&
      protectedDoc !== undefined &&
      productReviewsEnabledFromDocument(protectedDoc);
    const reviewAvailability =
      options.includeRatings && !reviewsEnabled ? { reviewsEnabled: false } : null;
    const categories = protectedDoc?.categories;
    if (
      selectedCategories &&
      (!Array.isArray(categories) ||
        !categories.some(
          (category) => typeof category === "string" && selectedCategories.has(category),
        ))
    ) {
      return [];
    }
    const tags = protectedDoc?.tags;
    if (
      tagIds.size > 0 &&
      (!Array.isArray(tags) || !tags.some((tag) => typeof tag === "string" && tagIds.has(tag)))
    ) {
      return [];
    }
    if (doc.productType === "external") {
      if (
        !protectedDoc ||
        protectedDoc.productType !== "external" ||
        typeof doc.title !== "string"
      ) {
        return [];
      }
      const currency = catalogCurrencies.find((item) => item === protectedDoc.externalCurrency);
      const amount = protectedDoc.externalPriceCents;
      const regularPrice =
        protectedDoc.externalPriceEnabled === true &&
        currency &&
        typeof amount === "number" &&
        Number.isSafeInteger(amount) &&
        amount >= 0
          ? { currency, amount }
          : undefined;
      const salePrice = regularPrice
        ? activeSalePrice({
            regularPrice: regularPrice.amount,
            enabled: protectedDoc.externalSalePriceEnabled === true,
            salePrice: protectedDoc.externalSalePriceCents,
            startsOn: protectedDoc.externalSaleStartsOn,
            endsOn: protectedDoc.externalSaleEndsOn,
            now,
            timeZone,
          })
        : null;
      const price =
        regularPrice && salePrice !== null ? { ...regularPrice, amount: salePrice } : regularPrice;
      const saleDates =
        salePrice !== null
          ? saleMetadataDates({
              startsOn: protectedDoc.externalSaleStartsOn,
              endsOn: protectedDoc.externalSaleEndsOn,
              timeZone,
            })
          : {};
      return [
        {
          id,
          productType: "external",
          title: doc.title,
          description: typeof doc.description === "string" ? doc.description : "",
          ...(typeof doc.shortDescription === "string" && doc.shortDescription
            ? { shortDescription: doc.shortDescription }
            : null),
          ...(doc.featured === true ? { featured: true as const } : null),
          image: typeof doc.image === "string" && doc.image ? doc.image : null,
          ...(typeof doc.mpn === "string" && doc.mpn ? { mpn: doc.mpn } : null),
          variants: [],
          ...reviewAvailability,
          ...galleryProjection,
          ...brandProjection,
          external: {
            url: safeExternalUrl(protectedDoc.externalUrl),
            label:
              typeof protectedDoc.externalButtonText === "string" &&
              protectedDoc.externalButtonText.trim()
                ? protectedDoc.externalButtonText
                : "Visit product",
            ...(price ? { price } : null),
            ...(salePrice !== null && regularPrice
              ? {
                  regularPrice,
                  onSale: true as const,
                  ...(saleDates.start || saleDates.end ? { saleDates } : null),
                }
              : null),
          },
        },
      ];
    }
    if (doc.productType === "grouped") {
      if (typeof doc.title !== "string") {
        return [];
      }
      const groupedChildren: NonNullable<CatalogProduct["groupedChildren"]> = [];
      const seen = new Set<string>();
      const groupedProducts = protectedDoc?.groupedProducts;
      if (Array.isArray(groupedProducts)) {
        for (const childId of groupedProducts) {
          if (typeof childId !== "string" || seen.has(childId)) {
            continue;
          }
          seen.add(childId);
          const child = publicProducts.get(childId);
          const childVariants = variantsByProduct.get(childId);
          if (
            !child ||
            (child.productType !== undefined && child.productType !== "simple") ||
            typeof child.title !== "string" ||
            !childVariants?.length
          ) {
            continue;
          }
          groupedChildren.push({
            id: childId,
            title: child.title,
            description: typeof child.description === "string" ? child.description : "",
            image: typeof child.image === "string" && child.image ? child.image : null,
            ...(typeof child.mpn === "string" && child.mpn ? { mpn: child.mpn } : null),
            variants: childVariants,
          });
        }
      }
      return [
        {
          id,
          productType: "grouped",
          title: doc.title,
          description: typeof doc.description === "string" ? doc.description : "",
          ...(typeof doc.shortDescription === "string" && doc.shortDescription
            ? { shortDescription: doc.shortDescription }
            : null),
          ...(doc.featured === true ? { featured: true as const } : null),
          image: typeof doc.image === "string" && doc.image ? doc.image : null,
          ...(typeof doc.mpn === "string" && doc.mpn ? { mpn: doc.mpn } : null),
          variants: [],
          ...reviewAvailability,
          ...galleryProjection,
          ...brandProjection,
          groupedChildren,
        },
      ];
    }
    return typeof doc.title === "string" && variants
      ? [
          {
            id,
            productType:
              doc.productType === "bundle"
                ? "bundle"
                : doc.productType === "variable"
                  ? "variable"
                  : "simple",
            ...(doc.productType === "variable" &&
            typeof protectedDoc?.sku === "string" &&
            protectedDoc.sku
              ? { sku: protectedDoc.sku }
              : null),
            title: doc.title,
            description: typeof doc.description === "string" ? doc.description : "",
            ...(typeof doc.shortDescription === "string" && doc.shortDescription
              ? { shortDescription: doc.shortDescription }
              : null),
            ...(doc.featured === true ? { featured: true as const } : null),
            image: typeof doc.image === "string" && doc.image ? doc.image : null,
            ...(typeof doc.mpn === "string" && doc.mpn ? { mpn: doc.mpn } : null),
            variants,
            ...reviewAvailability,
            ...galleryProjection,
            ...brandProjection,
          },
        ]
      : [];
  });
  const menuOrderByProductId = new Map<string, number>();
  if (includeMenuOrder) {
    for (const { id } of products) {
      const menuOrder = productLinks?.get(id)?.menuOrder;
      menuOrderByProductId.set(
        id,
        typeof menuOrder === "number" && Number.isSafeInteger(menuOrder) ? menuOrder : 0,
      );
    }
  }
  if (catalog.some((product) => !product.image)) {
    const placeholderImage = await loadStorePlaceholderImage();
    if (placeholderImage) {
      for (const product of catalog) {
        if (!product.image) {
          product.placeholderImage = placeholderImage;
        }
      }
    }
  }
  const selectedCatalog = options.search ? searchCatalog(catalog, options.search) : catalog;
  if (options.includeRatings && selectedCatalog.length > 0) {
    await attachCatalogRatingSummaries(
      selectedCatalog.filter((product) => product.reviewsEnabled !== false),
    );
  }
  return {
    catalog: selectedCatalog,
    menuOrderByProductId,
    ...(options.includeAttributeTerms
      ? {
          attributeTermsByProductId: new Map(
            selectedCatalog.map(({ id }) => {
              const terms = productLinks?.get(id)?.attributeTerms;
              return [
                id,
                new Set(
                  Array.isArray(terms)
                    ? terms.filter((term): term is string => typeof term === "string")
                    : [],
                ),
              ] as const;
            }),
          ),
        }
      : null),
    ...(includeMenuOrder
      ? {
          catalogDateByProductId: new Map(
            products.flatMap(({ id }) => {
              const date = productLinks?.get(id)?.catalogDate;
              const timestamp = catalogDateTimestamp(date);
              return timestamp !== undefined ? [[id, timestamp] as const] : [];
            }),
          ),
        }
      : null),
  };
}

function productHasPublicStock(
  document: ReadResult["doc"],
  productId: string,
  variantsByProduct: ReadonlyMap<string, Array<CatalogVariant>>,
  publicProducts: ReadonlyMap<string, ReadResult["doc"]>,
  protectedProducts: ReadonlyMap<string, ReadResult["doc"]> | undefined,
) {
  if (document.productType === "external") {
    return true;
  }
  if (document.productType === "grouped") {
    const children = protectedProducts?.get(productId)?.groupedProducts;
    return (
      Array.isArray(children) &&
      children.some((childId) => {
        if (typeof childId !== "string") {
          return false;
        }
        const child = publicProducts.get(childId);
        return (
          child !== undefined &&
          (child.productType === undefined || child.productType === "simple") &&
          (variantsByProduct.get(childId)?.some(({ inStock }) => inStock) ?? false)
        );
      })
    );
  }
  return variantsByProduct.get(productId)?.some(({ inStock }) => inStock) ?? false;
}

export const catalogRelevanceVersion = 1;

export interface CatalogBrowseOptions extends CatalogTaxonomyOptions {
  /** Filters apply to this query only, before sorting and pagination. */
  filters?: CatalogFilters;
  page: number;
  pageSize?: number;
  order?:
    | "menu-order"
    | "title-asc"
    | "title-desc"
    | "price-asc"
    | "price-desc"
    | "rating"
    | "date-desc"
    | "relevance"
    | "popularity";
}

export const catalogSortVersion = 1;
export const catalogPopularityVersion = 1;

export type CatalogAvailabilityStatus = "in-stock" | "out-of-stock" | "on-backorder";

export interface CatalogFilters {
  price?: { currency: string; minAmount?: number; maxAmount?: number };
  availability?:
    | "purchasable"
    | "unavailable"
    | CatalogAvailabilityStatus
    | ReadonlyArray<CatalogAvailabilityStatus>;
  minRating?: number;
  featured?: boolean;
}

export const catalogFilterVersion = 3;

export const catalogAttributeCountVersion = 1;

export interface CatalogAttributeCounts {
  id: string;
  name: string;
  terms: Array<{ id: string; name: string; count: number }>;
}

/**
 * Count distinct public products per published attribute value before pagination.
 * Each attribute is counted with its own selected values removed, retaining all
 * other taxonomy, search and browse filters.
 */
export async function readCatalogAttributeCounts(
  options: CatalogTaxonomyOptions & { filters?: CatalogFilters } = {},
): Promise<Array<CatalogAttributeCounts>> {
  validateCatalogFilters(options.filters);
  if ((options.attributeTermIds?.length ?? 0) > 100) {
    throw new RangeError("Select at most 100 catalog attribute values.");
  }
  const attributes = await readCatalogAttributes();
  const termOwners = new Map(
    attributes.flatMap(({ id, terms }) => terms.map((term) => [term.id, id] as const)),
  );
  const selected = new Map<string, Set<string>>();
  for (const term of options.attributeTermIds ?? []) {
    const owner = termOwners.get(term);
    if (!owner) {
      return [];
    }
    const values = selected.get(owner) ?? new Set<string>();
    values.add(term);
    selected.set(owner, values);
  }
  const { attributeTermIds: _attributeTermIds, filters, ...taxonomy } = options;
  const selection = await readCatalogSelection({
    ...taxonomy,
    includeAttributeTerms: true,
    includeRatings: filters?.minRating !== undefined,
  });
  const products = selection.catalog.filter((product) => matchesCatalogFilters(product, filters));
  const termsByProduct = selection.attributeTermsByProductId ?? new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const { id } of products) {
    const terms = termsByProduct.get(id);
    if (!terms) {
      continue;
    }
    const unmatched = [...selected].filter(
      ([, values]) => ![...values].some((value) => terms.has(value)),
    );
    for (const term of terms) {
      const owner = termOwners.get(term);
      if (
        owner &&
        (unmatched.length === 0 || (unmatched.length === 1 && unmatched[0]?.[0] === owner))
      ) {
        counts.set(term, (counts.get(term) ?? 0) + 1);
      }
    }
  }
  return attributes.map((attribute) => ({
    ...attribute,
    terms: attribute.terms.map((term) => ({ ...term, count: counts.get(term.id) ?? 0 })),
  }));
}

function validateCatalogFilters(filters: CatalogFilters | undefined) {
  if (!filters) {
    return;
  }
  if (filters.featured !== undefined && typeof filters.featured !== "boolean") {
    throw new RangeError("Catalog featured filter must be a boolean");
  }
  const price = filters.price;
  if (
    price &&
    (!catalogCurrencies.some((currency) => currency === price.currency) ||
      (price.minAmount !== undefined &&
        (!Number.isSafeInteger(price.minAmount) || price.minAmount < 0)) ||
      (price.maxAmount !== undefined &&
        (!Number.isSafeInteger(price.maxAmount) || price.maxAmount < 0)) ||
      (price.minAmount !== undefined &&
        price.maxAmount !== undefined &&
        price.minAmount > price.maxAmount) ||
      (price.minAmount === undefined && price.maxAmount === undefined))
  ) {
    throw new RangeError(
      "Catalog price filter requires a supported currency and valid minor-unit bounds",
    );
  }
  if (filters.availability !== undefined) {
    const values = Array.isArray(filters.availability)
      ? filters.availability
      : [filters.availability];
    if (
      values.some(
        (value) =>
          value !== "purchasable" &&
          value !== "unavailable" &&
          value !== "in-stock" &&
          value !== "out-of-stock" &&
          value !== "on-backorder",
      )
    ) {
      throw new RangeError("Unsupported catalog availability filter");
    }
  }
  if (
    filters.minRating !== undefined &&
    (!Number.isInteger(filters.minRating) || filters.minRating < 1 || filters.minRating > 5)
  ) {
    throw new RangeError("Catalog minimum rating must be a whole number from 1 to 5");
  }
}

function matchesCatalogFilters(product: CatalogProduct, filters: CatalogFilters | undefined) {
  if (!filters) {
    return true;
  }
  const { price, availability, minRating, featured } = filters;
  if (featured !== undefined && Boolean(product.featured) !== featured) {
    return false;
  }
  if (
    price &&
    !catalogPrices(product).some(
      (value) =>
        value.currency === price.currency &&
        (price.minAmount === undefined || value.amount >= price.minAmount) &&
        (price.maxAmount === undefined || value.amount <= price.maxAmount),
    )
  ) {
    return false;
  }
  if (availability) {
    if (
      Array.isArray(availability) ||
      availability === "in-stock" ||
      availability === "out-of-stock" ||
      availability === "on-backorder"
    ) {
      const selected = new Set(Array.isArray(availability) ? availability : [availability]);
      if (selected.size > 0) {
        const variants = [
          ...product.variants,
          ...(product.groupedChildren ?? []).flatMap((child) => child.variants),
        ];
        const matches =
          (Boolean(product.external) && selected.has("in-stock")) ||
          variants.some(({ inStock, onBackorder }) =>
            selected.has(onBackorder ? "on-backorder" : inStock ? "in-stock" : "out-of-stock"),
          );
        if (!matches) {
          return false;
        }
      }
    } else {
      const purchasable =
        Boolean(product.external) ||
        product.variants.some(({ inStock }) => inStock) ||
        (product.groupedChildren?.some((child) => child.variants.some(({ inStock }) => inStock)) ??
          false);
      if ((availability === "purchasable") !== purchasable) {
        return false;
      }
    }
  }
  return minRating === undefined || (product.ratingSummary?.averageRating ?? 0) >= minRating;
}

export class CatalogPriceOrderingUnsupportedError extends TypeError {
  readonly code = "CATALOG_PRICE_ORDERING_UNSUPPORTED";

  constructor() {
    super("Catalog price ordering requires a single currency");
    this.name = "CatalogPriceOrderingUnsupportedError";
  }
}

function catalogPrices(product: CatalogProduct): Array<Money> {
  if (product.external) {
    return product.external.price ? [product.external.price] : [];
  }
  return [
    ...product.variants.map(({ price }) => price),
    ...(product.groupedChildren ?? []).flatMap((child) => child.variants.map(({ price }) => price)),
  ];
}

/** Aggregate only approved rating values for products already selected publicly. */
async function readCatalogRatingSummaries(productIds: ReadonlyArray<string>) {
  const totals = new Map<string, { sum: number; count: number }>();
  const context = systemContext("Aggregate approved ratings for publicly selected products", {
    mode: "live",
  });
  for (let offset = 0; offset < productIds.length; offset += 64) {
    const batch = productIds.slice(offset, offset + 64);
    let cursor: string | undefined;
    do {
      const page = await listAs(context, {
        collection: reviewCollection.name,
        cursor,
        limit: 100,
        populate: false,
        where: { product: { in: batch }, status: "approved" },
      });
      for (const { doc } of page.items) {
        if (doc.published !== true || typeof doc.product !== "string") {
          continue;
        }
        const rating = doc.rating;
        if (!batch.includes(doc.product) || !isCatalogReviewRating(rating)) {
          continue;
        }
        const current = totals.get(doc.product) ?? { sum: 0, count: 0 };
        totals.set(doc.product, { sum: current.sum + rating, count: current.count + 1 });
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  return new Map(
    [...totals].map(([productId, { sum, count }]) => [
      productId,
      { averageRating: sum / count, count },
    ]),
  );
}

function compareCatalogIdsDescending(left: string, right: string) {
  const leftIsNumeric = /^(?:0|[1-9]\d*)$/.test(left);
  const rightIsNumeric = /^(?:0|[1-9]\d*)$/.test(right);
  if (leftIsNumeric !== rightIsNumeric) {
    return leftIsNumeric ? -1 : 1;
  }
  if (leftIsNumeric) {
    const a = BigInt(left);
    const b = BigInt(right);
    return a === b ? 0 : a > b ? -1 : 1;
  }
  return left === right ? 0 : left > right ? -1 : 1;
}

function compareCatalogIdsAscending(left: string, right: string) {
  const leftIsNumeric = /^(?:0|[1-9]\d*)$/.test(left);
  const rightIsNumeric = /^(?:0|[1-9]\d*)$/.test(right);
  if (leftIsNumeric !== rightIsNumeric) {
    return leftIsNumeric ? -1 : 1;
  }
  if (leftIsNumeric) {
    const a = BigInt(left);
    const b = BigInt(right);
    return a === b ? 0 : a < b ? -1 : 1;
  }
  return left === right ? 0 : left < right ? -1 : 1;
}

async function attachCatalogRatingSummaries(products: Array<CatalogProduct>) {
  if (products.length === 0) {
    return;
  }
  const reviewSettings = await loadStoreProductReviewSettings();
  if (!reviewSettings.enabled || !reviewSettings.ratingsEnabled) {
    return;
  }
  const enabledProductIds = new Set<string>();
  const context = systemContext("Resolve review availability for public catalog products", {
    mode: "live",
  });
  for (let offset = 0; offset < products.length; offset += 32) {
    let records: Array<ReadResult | null>;
    try {
      records = await Promise.all(
        products
          .slice(offset, offset + 32)
          .map(({ id }) =>
            getAs(context, { collection: productCollection.name, id, populate: false }),
          ),
      );
    } catch {
      return;
    }
    for (const record of records) {
      if (record?.doc.published === true && productReviewsEnabledFromDocument(record.doc)) {
        enabledProductIds.add(record.id);
      }
    }
  }
  if (enabledProductIds.size === 0) {
    return;
  }
  const summaries = await readCatalogRatingSummaries([...enabledProductIds]);
  for (const product of products) {
    if (!enabledProductIds.has(product.id)) {
      continue;
    }
    const summary = summaries.get(product.id);
    if (summary) {
      product.ratingSummary = summary;
    }
  }
}

/** Sort and paginate the public catalog after applying the requested filters. */
export async function browseCatalog(options: CatalogBrowseOptions) {
  const { page, search, categoryId, categoryIds, tagId, tagIds, attributeTermIds } = options;
  const pageSize = options.pageSize ?? (await loadStoreCatalogPageSize());
  validateCatalogFilters(options.filters);
  const searchTerms = catalogSearchTerms(search ?? "");
  const hasPositiveSearch = searchTerms.some(({ excluded }) => !excluded);
  const requestedOrder = options.order ?? (hasPositiveSearch ? "relevance" : "menu-order");
  const order =
    requestedOrder === "relevance" && !hasPositiveSearch ? "menu-order" : requestedOrder;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("Catalog page and pageSize must be positive safe integers");
  }
  if (
    order !== "menu-order" &&
    order !== "title-asc" &&
    order !== "title-desc" &&
    order !== "price-asc" &&
    order !== "price-desc" &&
    order !== "rating" &&
    order !== "date-desc" &&
    order !== "relevance" &&
    order !== "popularity"
  ) {
    throw new TypeError("Unsupported catalog ordering");
  }
  const selection = await readCatalogSelection(
    {
      search,
      categoryId,
      categoryIds,
      tagId,
      tagIds,
      attributeTermIds,
      includeBundles: options.includeBundles,
      includeRatings: order === "rating" || options.filters?.minRating !== undefined,
    },
    undefined,
    order === "menu-order" || order === "date-desc",
  );
  const { menuOrderByProductId, catalogDateByProductId } = selection;
  const items = selection.catalog.filter((product) =>
    matchesCatalogFilters(product, options.filters),
  );
  const popularity =
    order === "popularity" ? await readCatalogPopularity(items.map(({ id }) => id)) : null;
  const priceByProductId = new Map<string, Money | undefined>();
  if (order === "price-asc" || order === "price-desc") {
    const currencies = new Set<string>();
    for (const product of items) {
      const prices = catalogPrices(product);
      let selectedPrice: Money | undefined;
      for (const price of prices) {
        currencies.add(price.currency);
        if (
          !selectedPrice ||
          (order === "price-asc" && price.amount < selectedPrice.amount) ||
          (order === "price-desc" && price.amount > selectedPrice.amount)
        ) {
          selectedPrice = price;
        }
      }
      priceByProductId.set(product.id, selectedPrice);
    }
    if (currencies.size > 1) {
      throw new CatalogPriceOrderingUnsupportedError();
    }
  }
  items.sort((left, right) => {
    if (popularity) {
      const a = popularity.get(left.id) ?? 0n;
      const b = popularity.get(right.id) ?? 0n;
      return a === b ? compareCatalogIdsDescending(left.id, right.id) : a > b ? -1 : 1;
    }
    if (order === "date-desc") {
      const leftDate = catalogDateByProductId?.get(left.id);
      const rightDate = catalogDateByProductId?.get(right.id);
      if (leftDate !== rightDate) {
        if (leftDate === undefined) {
          return 1;
        }
        if (rightDate === undefined) {
          return -1;
        }
        return rightDate - leftDate;
      }
      return compareCatalogIdsDescending(left.id, right.id);
    }
    if (order === "relevance") {
      const rankDifference =
        catalogSearchRank(left, searchTerms, search ?? "") -
        catalogSearchRank(right, searchTerms, search ?? "");
      return rankDifference || compareCatalogIdsDescending(left.id, right.id);
    }
    if (order === "menu-order") {
      const menuOrderDifference =
        (menuOrderByProductId.get(left.id) ?? 0) - (menuOrderByProductId.get(right.id) ?? 0);
      if (menuOrderDifference !== 0) {
        return menuOrderDifference;
      }
      const a = left.title.toLowerCase();
      const b = right.title.toLowerCase();
      if (a !== b) {
        return a < b ? -1 : 1;
      }
      return compareCatalogIdsAscending(left.id, right.id);
    }
    if (order === "price-asc" || order === "price-desc") {
      const leftPrice = priceByProductId.get(left.id);
      const rightPrice = priceByProductId.get(right.id);
      if (!leftPrice || !rightPrice) {
        if (!leftPrice && rightPrice) {
          return 1;
        }
        if (leftPrice && !rightPrice) {
          return -1;
        }
      } else if (leftPrice.amount !== rightPrice.amount) {
        return order === "price-asc"
          ? leftPrice.amount - rightPrice.amount
          : rightPrice.amount - leftPrice.amount;
      }
      if (left.id === right.id) {
        return 0;
      }
      return order === "price-asc"
        ? compareCatalogIdsAscending(left.id, right.id)
        : compareCatalogIdsDescending(left.id, right.id);
    }
    if (order === "rating") {
      const leftRating = left.ratingSummary?.averageRating ?? 0;
      const rightRating = right.ratingSummary?.averageRating ?? 0;
      if (leftRating !== rightRating) {
        return rightRating - leftRating;
      }
      const countDifference = (right.ratingSummary?.count ?? 0) - (left.ratingSummary?.count ?? 0);
      return countDifference || compareCatalogIdsDescending(left.id, right.id);
    }
    const a = left.title.toLowerCase();
    const b = right.title.toLowerCase();
    if (a !== b) {
      return (a < b ? -1 : 1) * (order === "title-asc" ? 1 : -1);
    }
    return compareCatalogIdsAscending(left.id, right.id);
  });
  const total = items.length;
  const pageCount = Math.ceil(total / pageSize);
  const offset = page > pageCount ? total : (page - 1) * pageSize;
  const pageItems = items.slice(offset, offset + pageSize);
  if (order !== "rating") {
    await attachCatalogRatingSummaries(pageItems);
  }
  return { items: pageItems, total, page, pageSize, pageCount };
}

export { loadStoreCatalogPageSize };

export function variationSelectionConstraints(
  doc: ReadResult["doc"],
  options: Array<CatalogAttribute>,
) {
  const terms = doc.variationAttributeTerms;
  const any = doc.variationAnyAttributes ?? [];
  const order = doc.variationMenuOrder ?? 0;
  if (
    !Array.isArray(terms) ||
    !Array.isArray(any) ||
    !terms.every((id): id is string => typeof id === "string") ||
    !any.every((id): id is string => typeof id === "string") ||
    new Set(terms).size !== terms.length ||
    new Set(any).size !== any.length ||
    typeof order !== "number" ||
    !Number.isSafeInteger(order) ||
    terms.length + any.length !== options.length ||
    !any.every((id) => options.some((option) => option.id === id)) ||
    !terms.every((id) => options.some((option) => option.terms.some((term) => term.id === id))) ||
    !options.every(
      (option) =>
        option.terms.filter((term) => terms.includes(term.id)).length +
          Number(any.includes(option.id)) ===
        1,
    )
  ) {
    return null;
  }
  return { terms, order };
}

/**
 * Read the published attribute choices assigned to a variable product.
 * Invalid or private assignments are not exposed as selectable values.
 */
export async function readCatalogVariationOptions(
  productId: string,
): Promise<Array<CatalogAttribute>> {
  if (typeof productId !== "string" || productId.length === 0) {
    return [];
  }
  const product = await getAs(publicContext(), {
    collection: productCollection.name,
    id: productId,
    populate: false,
  });
  if (!product || product.doc.published !== true || product.doc.productType !== "variable") {
    return [];
  }
  const fields = (await readProtectedCatalogFields(productCollection.name, [product])).get(
    productId,
  );
  const assigned = fields?.attributeTerms;
  if (!Array.isArray(assigned) || !assigned.every((id) => typeof id === "string")) {
    return [];
  }
  const ids = new Set<string>(assigned);
  const attributes = await readCatalogAttributes();
  const options = attributes
    .map((attribute) => ({ ...attribute, terms: attribute.terms.filter(({ id }) => ids.has(id)) }))
    .filter(({ terms }) => terms.length > 0);
  // A missing or unpublished term makes the product configuration incomplete.
  if (
    options.reduce((count, { terms }) => count + terms.length, 0) !== ids.size ||
    !options.length
  ) {
    return [];
  }
  const variants = await listPublished(productVariantCollection.name, true, [productId]);
  return variants.some((row) => {
    const { doc } = row;
    return (
      doc.published === true &&
      doc.product === productId &&
      variationSelectionConstraints(doc, options) !== null &&
      parseCatalogVariant(row) !== null
    );
  })
    ? options
    : [];
}

/** Read valid published defaults for the currently available variation choices. */
export async function readCatalogDefaultVariationTerms(productId: string): Promise<Array<string>> {
  const options = await readCatalogVariationOptions(productId);
  if (!options.length) {
    return [];
  }
  const fields = (
    await readProtectedCatalogFields(productCollection.name, [{ id: productId }])
  ).get(productId);
  const defaults = fields?.defaultVariationTerms;
  if (
    !Array.isArray(defaults) ||
    defaults.length > 100 ||
    !defaults.every((id): id is string => typeof id === "string") ||
    new Set(defaults).size !== defaults.length
  ) {
    return [];
  }
  const selected = new Set(defaults);
  const matched = options.map(({ terms }) => terms.filter(({ id }) => selected.has(id)));
  if (matched.some((terms) => terms.length > 1) || matched.flat().length !== selected.size) {
    return [];
  }
  return matched.flat().map(({ id }) => id);
}

/**
 * Resolve a published variation from one term per assigned attribute.
 * Explicit wildcard attributes match any assigned term. Ties, incomplete and
 * foreign selections fail closed. Cart writes still
 * resolve price and stock independently from the returned variant ID.
 */
export async function resolveCatalogVariation(
  productId: string,
  selectedTermIds: ReadonlyArray<string>,
): Promise<{ id: string; sku: string; requiresSelection?: true } | null> {
  if (
    !Array.isArray(selectedTermIds) ||
    selectedTermIds.length === 0 ||
    selectedTermIds.length > 100 ||
    !selectedTermIds.every((id) => typeof id === "string" && id.length > 0) ||
    new Set(selectedTermIds).size !== selectedTermIds.length
  ) {
    return null;
  }
  const options = await readCatalogVariationOptions(productId);
  const selected = new Set(selectedTermIds);
  if (
    options.length !== selected.size ||
    !options.every(({ terms }) => terms.filter(({ id }) => selected.has(id)).length === 1)
  ) {
    return null;
  }
  const variants = await listPublished(productVariantCollection.name, true, [productId]);
  const matches = variants
    .flatMap((row) => {
      if (row.doc.published !== true || row.doc.product !== productId) {
        return [];
      }
      const constraints = variationSelectionConstraints(row.doc, options);
      if (!constraints || !constraints.terms.every((id) => selected.has(id))) {
        return [];
      }
      const variant = parseCatalogVariant(row);
      return variant
        ? [
            {
              id: variant.id,
              sku: variant.sku,
              order: constraints.order,
              wildcard: constraints.terms.length < options.length,
            },
          ]
        : [];
    })
    .sort((a, b) => a.order - b.order);
  if (!matches.length || (matches.length > 1 && matches[0].order === matches[1].order)) {
    return null;
  }
  return {
    id: matches[0].id,
    sku: matches[0].sku,
    ...(matches[0].wildcard ? { requiresSelection: true as const } : null),
  };
}

import { z } from "zod";
import { catalogSearchSchema } from "./catalog-view.ts";
import { catalogFilterQuery } from "./catalog-filter-state.ts";
import { catalogTaxonomyQuery } from "./catalog-taxonomy-state.ts";

export const collectionKeys = ["recent", "all"] as const;
export type CollectionKey = (typeof collectionKeys)[number];
export type CollectionSearch = ReturnType<typeof catalogSearchSchema.parse>;

const searchFields = [
  "q",
  "category",
  "tag",
  "categoryIds",
  "tagIds",
  "attributeTermIds",
  "currency",
  "minPrice",
  "maxPrice",
  "availability",
  "rating",
  "page",
  "order",
] as const;

const collectionQuerySchema = z.object({
  "recent.q": z.unknown().optional(),
  "recent.category": z.unknown().optional(),
  "recent.tag": z.unknown().optional(),
  "recent.categoryIds": z.unknown().optional(),
  "recent.tagIds": z.unknown().optional(),
  "recent.attributeTermIds": z.unknown().optional(),
  "recent.currency": z.unknown().optional(),
  "recent.minPrice": z.unknown().optional(),
  "recent.maxPrice": z.unknown().optional(),
  "recent.availability": z.unknown().optional(),
  "recent.rating": z.unknown().optional(),
  "recent.page": z.unknown().optional(),
  "recent.order": z.unknown().optional(),
  "all.q": z.unknown().optional(),
  "all.category": z.unknown().optional(),
  "all.tag": z.unknown().optional(),
  "all.categoryIds": z.unknown().optional(),
  "all.tagIds": z.unknown().optional(),
  "all.attributeTermIds": z.unknown().optional(),
  "all.currency": z.unknown().optional(),
  "all.minPrice": z.unknown().optional(),
  "all.maxPrice": z.unknown().optional(),
  "all.availability": z.unknown().optional(),
  "all.rating": z.unknown().optional(),
  "all.page": z.unknown().optional(),
  "all.order": z.unknown().optional(),
});

export function validateCollectionQuery(search: object) {
  return collectionQuerySchema.parse(search);
}

/** Decode each collection independently from the same URL. */
export function parseCollectionSearch(search: object) {
  const normalized = z
    .object({ recent: catalogSearchSchema, all: catalogSearchSchema })
    .safeParse(search);
  if (normalized.success) {
    return normalized.data;
  }
  const query = collectionQuerySchema.parse(search);
  function parse(key: CollectionKey) {
    const values = Object.fromEntries(
      searchFields.flatMap((field) => {
        const value = query[`${key}.${field}`];
        return value === undefined ? [] : [[field, value]];
      }),
    );
    return catalogSearchSchema.parse(values);
  }
  return { recent: parse("recent"), all: parse("all") };
}

/** Serialize a collection without changing the other collection's filters. */
export function collectionSearchParams(key: CollectionKey, search: CollectionSearch) {
  const { q, category, tag, page, order, categoryIds, tagIds, attributeTermIds, ...filters } =
    search;
  const entries = [
    q && `q=${encodeURIComponent(q)}`,
    category && `category=${encodeURIComponent(category)}`,
    tag && `tag=${encodeURIComponent(tag)}`,
    page && `page=${page}`,
    order && `order=${order}`,
    ...catalogFilterQuery(filters),
    ...catalogTaxonomyQuery({ categoryIds, tagIds, attributeTermIds }),
  ]
    .filter(Boolean)
    .join("&");
  const params = new URLSearchParams();
  for (const [field, value] of new URLSearchParams(entries)) {
    params.append(`${key}.${field}`, value);
  }
  return params;
}

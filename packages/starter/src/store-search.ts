import { defaultStringifySearch } from "@tanstack/react-router";
import { catalogTaxonomyQuery, parseCatalogSearch } from "./catalog-taxonomy-state.ts";

export function parseStoreSearch(search: string) {
  const params = new URLSearchParams(search);
  const minTotal = params.get("minTotal");
  const maxTotal = params.get("maxTotal");
  const collectionFields = Object.fromEntries(
    ["recent", "all"].flatMap((collection) =>
      [
        "q",
        "category",
        "tag",
        "minPrice",
        "maxPrice",
        "rating",
        "categoryIds",
        "tagIds",
        "attributeTermIds",
        "availability",
      ].flatMap((field) => {
        const key = `${collection}.${field}`;
        const values = params.getAll(key);
        return values.length ? [[key, values.length === 1 ? values[0] : values]] : [];
      }),
    ),
  );
  return {
    ...parseCatalogSearch(search),
    ...collectionFields,
    ...(minTotal === null ? null : { minTotal }),
    ...(maxTotal === null ? null : { maxTotal }),
  };
}

function strings(value: unknown) {
  return typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
}

export function stringifyStoreSearch(search: Parameters<typeof defaultStringifySearch>[0]) {
  const {
    minTotal,
    maxTotal,
    categoryIds,
    tagIds,
    attributeTermIds,
    q: _q,
    category: _category,
    tag: _tag,
    minPrice: _minPrice,
    maxPrice: _maxPrice,
    rating: _rating,
    ...rest
  } = search;
  const totals = catalogTaxonomyQuery({
    categoryIds: strings(categoryIds),
    tagIds: strings(tagIds),
    attributeTermIds: strings(attributeTermIds),
  });
  for (const collection of ["recent", "all"]) {
    for (const field of [
      "q",
      "category",
      "tag",
      "minPrice",
      "maxPrice",
      "rating",
      "categoryIds",
      "tagIds",
      "attributeTermIds",
      "availability",
    ]) {
      const key = `${collection}.${field}`;
      const value: unknown = rest[key];
      if (value === undefined) {
        continue;
      }
      delete rest[key];
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (typeof entry === "string") {
          totals.push(`${key}=${encodeURIComponent(entry)}`);
        }
      }
    }
  }
  const base = defaultStringifySearch(rest);
  for (const key of ["q", "category", "tag", "minPrice", "maxPrice", "rating"]) {
    const value: unknown = search[key];
    if (typeof value === "string") {
      totals.push(`${key}=${encodeURIComponent(value)}`);
    }
  }
  if (typeof minTotal === "string") {
    totals.push(`minTotal=${encodeURIComponent(minTotal)}`);
  }
  if (typeof maxTotal === "string") {
    totals.push(`maxTotal=${encodeURIComponent(maxTotal)}`);
  }
  return totals.length ? `${base}${base ? "&" : "?"}${totals.join("&")}` : base;
}

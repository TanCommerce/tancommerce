import { defaultStringifySearch } from "@tanstack/react-router";
import { catalogTaxonomyQuery, parseCatalogSearch } from "./catalog-taxonomy-state.ts";

export function parseStoreSearch(search: string) {
  const params = new URLSearchParams(search);
  const minTotal = params.get("minTotal");
  const maxTotal = params.get("maxTotal");
  return {
    ...parseCatalogSearch(search),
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
  const base = defaultStringifySearch(rest);
  const totals = catalogTaxonomyQuery({
    categoryIds: strings(categoryIds),
    tagIds: strings(tagIds),
    attributeTermIds: strings(attributeTermIds),
  });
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

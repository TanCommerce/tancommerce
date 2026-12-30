import { defaultParseSearch } from "@tanstack/react-router";

export type CatalogTaxonomySelection = {
  categoryIds?: ReadonlyArray<string>;
  tagIds?: ReadonlyArray<string>;
  attributeTermIds?: ReadonlyArray<string>;
};

export function catalogTaxonomyQuery({
  categoryIds,
  tagIds,
  attributeTermIds,
}: CatalogTaxonomySelection = {}) {
  return [
    ...(categoryIds ?? []).map((id) => `categoryIds=${encodeURIComponent(id)}`),
    ...(tagIds ?? []).map((id) => `tagIds=${encodeURIComponent(id)}`),
    ...(attributeTermIds ?? []).map((id) => `attributeTermIds=${encodeURIComponent(id)}`),
  ];
}

/** Preserve taxonomy IDs as text when the router parses JSON-like query values. */
export function parseCatalogSearch(search: string) {
  const parsed = defaultParseSearch(search);
  const params = new URLSearchParams(search);
  const categoryIds = params.getAll("categoryIds");
  const tagIds = params.getAll("tagIds");
  const attributeTermIds = params.getAll("attributeTermIds");
  const textFields = Object.fromEntries(
    ["q", "category", "tag", "minPrice", "maxPrice", "rating"].flatMap((key) => {
      const value = params.get(key);
      return value === null ? [] : [[key, value]];
    }),
  );
  return {
    ...parsed,
    ...textFields,
    ...(categoryIds.length ? { categoryIds } : null),
    ...(tagIds.length ? { tagIds } : null),
    ...(attributeTermIds.length ? { attributeTermIds } : null),
  };
}

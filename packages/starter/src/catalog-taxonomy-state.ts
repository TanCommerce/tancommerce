import { defaultParseSearch } from "@tanstack/react-router";

export type CatalogTaxonomySelection = {
  categoryIds?: ReadonlyArray<string>;
  tagIds?: ReadonlyArray<string>;
};

export function catalogTaxonomyQuery({ categoryIds, tagIds }: CatalogTaxonomySelection = {}) {
  return [
    ...(categoryIds ?? []).map((id) => `categoryIds=${encodeURIComponent(id)}`),
    ...(tagIds ?? []).map((id) => `tagIds=${encodeURIComponent(id)}`),
  ];
}

/** Preserve taxonomy IDs as text when the router parses JSON-like query values. */
export function parseCatalogSearch(search: string) {
  const parsed = defaultParseSearch(search);
  const params = new URLSearchParams(search);
  const categoryIds = params.getAll("categoryIds");
  const tagIds = params.getAll("tagIds");
  return {
    ...parsed,
    ...(categoryIds.length ? { categoryIds } : null),
    ...(tagIds.length ? { tagIds } : null),
  };
}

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
  function ids(key: "categoryIds" | "tagIds" | "attributeTermIds") {
    const values = params.getAll(key);
    // Older router URLs encoded an entire selection as a JSON array.
    if (values.length === 1 && values[0]?.startsWith("[")) {
      try {
        const decoded: unknown = JSON.parse(values[0]);
        if (
          Array.isArray(decoded) &&
          decoded.every((value): value is string => typeof value === "string")
        ) {
          return decoded;
        }
      } catch {
        // A literal ID may begin with a bracket.
      }
    }
    return values;
  }
  const categoryIds = ids("categoryIds");
  const tagIds = ids("tagIds");
  const attributeTermIds = ids("attributeTermIds");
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

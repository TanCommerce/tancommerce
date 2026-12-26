export type TaxonomyKind = "category" | "tag";
type Taxonomy = { id: string; name: string; slug: string | null };

export function taxonomyPagePath(kind: TaxonomyKind, slug: string | null | undefined) {
  if (!slug || slug.length > 200 || !/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(slug)) {
    return null;
  }
  return `/collections/${kind}/${encodeURIComponent(slug)}`;
}

/** Resolve only an unambiguous published taxonomy returned by the public catalog. */
export function resolveTaxonomyPage(values: ReadonlyArray<Taxonomy>, slug: string) {
  if (!taxonomyPagePath("category", slug)) {
    return null;
  }
  const matches = values.filter((value) => value.slug === slug);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function taxonomyPageLinks(
  kind: TaxonomyKind,
  values: ReadonlyArray<{
    id: string;
    name: string;
    slug?: string | null;
  }>,
) {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (value.slug) {
      counts.set(value.slug, (counts.get(value.slug) ?? 0) + 1);
    }
  }
  return values.flatMap((value) => {
    const path = taxonomyPagePath(kind, value.slug);
    return path && value.slug && counts.get(value.slug) === 1 ? [{ ...value, path }] : [];
  });
}

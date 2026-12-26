type SocialMeta = { property: string; content: string } | { name: string; content: string };

type CatalogSocialPreviewInput = {
  requestUrl: string;
  configuredOrigin?: string;
  canonicalPath?: string;
  storeName: string;
  storeDescription: string;
  image?: string;
  search: {
    q?: string;
    category?: string;
    tag?: string;
    categoryIds?: ReadonlyArray<string>;
    tagIds?: ReadonlyArray<string>;
    attributeTermIds?: ReadonlyArray<string>;
    currency?: string;
    minPrice?: string;
    maxPrice?: string;
    availability?: string | ReadonlyArray<string>;
    rating?: string;
  };
  categories: ReadonlyArray<{ id: string; name: string }>;
  tags: ReadonlyArray<{ id: string; name: string }>;
};

type CatalogSocialPreview = {
  title: string;
  meta: Array<SocialMeta>;
};

function webUrl(value: string, base?: string): URL | undefined {
  const url = URL.parse(value, base);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url
    : undefined;
}

function safeText(value: string, limit: number) {
  return value
    .replaceAll(/<[^>]*>/g, " ")
    .split("")
    .map((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127 ? " " : character;
    })
    .join("")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function categoryNames(
  ids: ReadonlyArray<string>,
  values: ReadonlyArray<{ id: string; name: string }>,
) {
  const byId = new Map(values.map((value) => [value.id, safeText(value.name, 120)]));
  return [...new Set(ids)].flatMap((id) => {
    const name = byId.get(id);
    return name ? [name] : [];
  });
}

function taxonomyLabel(names: ReadonlyArray<string>) {
  if (names.length === 0) {
    return undefined;
  }
  return names.length > 2
    ? `${names.slice(0, 2).join(", ")} +${names.length - 2}`
    : names.join(", ");
}

/** Build public shop, search, and taxonomy-filter metadata for the starter catalog route. */
export function catalogSocialPreview(input: CatalogSocialPreviewInput): CatalogSocialPreview {
  const origin = webUrl(input.configuredOrigin ?? input.requestUrl)?.origin;
  const storeName = safeText(input.storeName, 120) || "Shop";
  const query = safeText(input.search.q ?? "", 160);
  const categories = categoryNames(
    [
      ...(input.search.category ? [input.search.category] : []),
      ...(input.search.categoryIds ?? []),
    ],
    input.categories,
  );
  const tags = categoryNames(
    [...(input.search.tag ? [input.search.tag] : []), ...(input.search.tagIds ?? [])],
    input.tags,
  );
  const categoryLabel = taxonomyLabel(categories);
  const tagLabel = taxonomyLabel(tags);
  const title = query
    ? `Search: ${query} · ${storeName}`
    : categoryLabel
      ? `${categoryLabel} · ${storeName}`
      : tagLabel
        ? `${tagLabel} · ${storeName}`
        : storeName;
  const description = query
    ? `Products matching “${query}” at ${storeName}.`
    : categoryLabel
      ? `Browse ${categoryLabel} products at ${storeName}.`
      : tagLabel
        ? `Browse products tagged ${tagLabel} at ${storeName}.`
        : safeText(input.storeDescription, 200);
  const page = origin ? new URL("/", origin) : undefined;
  if (page && input.canonicalPath?.startsWith("/") && !input.canonicalPath.startsWith("//")) {
    page.pathname = input.canonicalPath;
  }
  const params = new URLSearchParams();
  for (const [key, value] of [
    ["q", query],
    ["category", input.search.category ?? ""],
    ["tag", input.search.tag ?? ""],
    ["currency", input.search.currency ?? ""],
    ["minPrice", input.search.minPrice ?? ""],
    ["maxPrice", input.search.maxPrice ?? ""],
  ] as const) {
    if (value) {
      params.append(key, value);
    }
  }
  const availabilityValues = input.search.availability;
  for (const value of availabilityValues === undefined
    ? []
    : typeof availabilityValues === "string"
      ? [availabilityValues]
      : availabilityValues) {
    params.append("availability", value);
  }
  if (input.search.rating) {
    params.append("rating", input.search.rating);
  }
  for (const id of input.search.categoryIds ?? []) {
    params.append("categoryIds", id);
  }
  for (const id of input.search.tagIds ?? []) {
    params.append("tagIds", id);
  }
  for (const id of input.search.attributeTermIds ?? []) {
    params.append("attributeTermIds", id);
  }
  if (page) {
    page.search = input.canonicalPath ? "" : params.toString();
  }
  const image = input.image && page ? webUrl(input.image, page.href)?.href : undefined;
  const cleanDescription = description.slice(0, 200);
  const meta: Array<SocialMeta> = [
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: storeName },
    { property: "og:title", content: title },
    { name: "twitter:card", content: image ? "summary_large_image" : "summary" },
  ];
  if (page) {
    meta.push({ property: "og:url", content: page.href });
  }
  if (cleanDescription) {
    meta.push({ property: "og:description", content: cleanDescription });
  }
  if (image) {
    meta.push(
      { property: "og:image", content: image },
      { property: "og:image:alt", content: title },
    );
  }
  return { title, meta };
}

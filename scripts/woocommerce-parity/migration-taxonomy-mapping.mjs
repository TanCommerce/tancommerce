/**
 * Resolve WooCommerce product category references to explicitly reviewed
 * TanCommerce category paths. The CSV importer creates missing path segments.
 */
export function categoryMappings(snapshot) {
  const mappings = snapshot.categoryMappings ?? [];
  if (!Array.isArray(mappings) || mappings.length > 5000) {
    throw new Error("Invalid category mappings.");
  }
  const byId = new Map();
  const paths = new Set();
  const prefixes = new Map();
  for (const mapping of mappings) {
    const { sourceId, sourceName, sourceSlug, path } = mapping ?? {};
    if (
      !Number.isSafeInteger(sourceId) ||
      sourceId <= 0 ||
      byId.has(sourceId) ||
      typeof sourceName !== "string" ||
      !sourceName ||
      typeof sourceSlug !== "string" ||
      !sourceSlug ||
      !Array.isArray(path) ||
      !path.length ||
      path.length > 32 ||
      path.some(
        (part) =>
          typeof part !== "string" ||
          !part ||
          part !== part.trim() ||
          part.length > 200 ||
          /[>\\\r\n]/.test(part) ||
          /^[=+@-]/.test(part),
      )
    ) {
      throw new Error("Invalid or duplicate category mapping.");
    }
    for (let length = 1; length <= path.length; length++) {
      const prefix = path.slice(0, length);
      const normalized = JSON.stringify(prefix.map((part) => part.toLowerCase()));
      const exact = JSON.stringify(prefix);
      if (prefixes.has(normalized) && prefixes.get(normalized) !== exact) {
        throw new Error("Category paths must use consistent capitalization.");
      }
      prefixes.set(normalized, exact);
    }
    const key = JSON.stringify(path.map((part) => part.toLowerCase()));
    if (paths.has(key)) {
      throw new Error("Category mappings must have distinct target paths.");
    }
    paths.add(key);
    byId.set(sourceId, { sourceName, sourceSlug, path });
  }
  return byId;
}

export function productCategoryCell(categories, mappings) {
  if (!Array.isArray(categories) || categories.length > 100) {
    return null;
  }
  const ids = new Set();
  const paths = [];
  for (const category of categories) {
    const mapping = mappings.get(category?.id);
    if (
      !mapping ||
      ids.has(category.id) ||
      category.name !== mapping.sourceName ||
      category.slug !== mapping.sourceSlug
    ) {
      return null;
    }
    ids.add(category.id);
    paths.push(mapping.path.map((part) => part.replaceAll(",", String.raw`\,`)).join(" > "));
  }
  return paths.join(", ");
}

/** Tags use the same reviewed source identities with a single target name. */
export function tagMappings(snapshot) {
  const mappings = snapshot.tagMappings ?? [];
  if (!Array.isArray(mappings) || mappings.length > 5000) {
    throw new Error("Invalid tag mappings.");
  }
  return categoryMappings({
    categoryMappings: mappings.map(({ sourceId, sourceName, sourceSlug, targetName }) => ({
      sourceId,
      sourceName,
      sourceSlug,
      path: [targetName],
    })),
  });
}

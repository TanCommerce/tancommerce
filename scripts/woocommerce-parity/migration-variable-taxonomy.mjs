import {
  categoryMappings,
  productCategoryCell,
  tagMappings,
} from "./migration-taxonomy-mapping.mjs";

/** Bind reviewed Woo taxonomy identities to existing published CMS records. */
export function variableTaxonomyBindings(source, product, kind) {
  const field = kind === "category" ? "categories" : "tags";
  if (!Object.hasOwn(product, field)) {
    return undefined;
  }
  const mappings = kind === "category" ? categoryMappings(source) : tagMappings(source);
  const raw = kind === "category" ? source.categoryMappings : source.tagMappings;
  const entries = raw ?? [];
  if (productCategoryCell(product[field], mappings) === null) {
    throw new Error("unmapped_" + field);
  }
  const ids = new Set();
  return product[field].map((term) => {
    const mapping = entries.find((entry) => entry.sourceId === term.id);
    if (
      typeof mapping?.targetId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(mapping.targetId) ||
      ids.has(mapping.targetId)
    ) {
      throw new Error("invalid_" + field + "_target");
    }
    ids.add(mapping.targetId);
    const path = mappings.get(term.id).path;
    if (path.some((part) => part.length > 200)) {
      throw new Error("invalid_" + field + "_target");
    }
    return { id: mapping.targetId, path };
  });
}

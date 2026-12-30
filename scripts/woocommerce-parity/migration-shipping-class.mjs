/** Map reviewed WooCommerce shipping-class identities to existing target names. */
export function shippingClassMappings(snapshot) {
  const mappings = snapshot.shippingClassMappings ?? [];
  if (!Array.isArray(mappings) || mappings.length > 5000) {
    throw new Error("Invalid shipping class mappings.");
  }
  const byId = new Map();
  const slugs = new Set();
  const names = new Set();
  for (const mapping of mappings) {
    const { sourceId, sourceSlug, targetName } = mapping ?? {};
    if (
      !Number.isSafeInteger(sourceId) ||
      sourceId <= 0 ||
      byId.has(sourceId) ||
      typeof sourceSlug !== "string" ||
      !sourceSlug ||
      slugs.has(sourceSlug) ||
      typeof targetName !== "string" ||
      !targetName ||
      targetName !== targetName.trim() ||
      targetName.length > 200 ||
      /[\\\r\n]/.test(targetName) ||
      /^[=+@-]/.test(targetName) ||
      names.has(targetName.toLocaleLowerCase())
    ) {
      throw new Error("Invalid or duplicate shipping class mapping.");
    }
    byId.set(sourceId, { sourceSlug, targetName });
    slugs.add(sourceSlug);
    names.add(targetName.toLocaleLowerCase());
  }
  return byId;
}

/** Return null when the source reference is incomplete or does not match. */
export function productShippingClass(product, mappings) {
  const id = product?.shipping_class_id;
  const slug = product?.shipping_class;
  if (id === 0 && (slug === "" || slug === undefined)) {
    return "";
  }
  const mapping = mappings.get(id);
  return mapping && mapping.sourceSlug === slug ? mapping.targetName : null;
}

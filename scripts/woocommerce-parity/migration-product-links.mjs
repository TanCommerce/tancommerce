/** Resolve Woo product IDs to stable, unambiguous SKUs in the same snapshot. */
export function linkedProductSkus(ids, product, productsById, idCounts, skuCounts) {
  if (!Array.isArray(ids) || ids.length > 100 || new Set(ids).size !== ids.length) {
    return null;
  }
  const skus = [];
  for (const id of ids) {
    const target = productsById.get(id);
    const sku = target?.sku;
    if (
      (target?.type !== "simple" &&
        !(target?.type === "variable" && target.status === "publish")) ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      id === product?.id ||
      idCounts.get(id) !== 1 ||
      typeof sku !== "string" ||
      !sku ||
      sku !== sku.trim() ||
      sku.length > 200 ||
      /[,\\\r\n]/.test(sku) ||
      /^id:/i.test(sku) ||
      (target.type === "variable" && /^[=+\-@]/.test(sku)) ||
      skuCounts.get(sku) !== 1
    ) {
      return null;
    }
    skus.push(sku);
  }
  return skus;
}

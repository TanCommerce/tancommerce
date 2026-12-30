import { productShippingClass, shippingClassMappings } from "./migration-shipping-class.mjs";

/** Resolve a reviewed source shipping class to an existing target identity. */
export function variableShippingClass(row, source, required) {
  if (!required) {
    return undefined;
  }
  const mappings = shippingClassMappings(source);
  const name = productShippingClass(row, mappings);
  if (name === null) {
    throw new Error("unmapped_shipping_class");
  }
  if (!name) {
    return null;
  }
  const mapping = source.shippingClassMappings.find(
    (entry) => entry.sourceId === row.shipping_class_id,
  );
  if (
    typeof mapping?.targetId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(mapping.targetId)
  ) {
    throw new Error("invalid_shipping_class_target");
  }
  return { id: mapping.targetId, name };
}

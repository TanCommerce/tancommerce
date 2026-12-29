import { z } from "zod";
import { productBundleSelectionSchema } from "./rules.ts";

export const bundleLineConfigurationSchema = z.strictObject({
  productId: z.string().min(1).max(200),
  quantity: z.int().min(1).max(1000),
  selection: productBundleSelectionSchema,
  key: z.string().min(1).max(80),
});

/** Describe the stored bundle identity for authorized staff without reading live settings. */
export function describeProductBundleOrderLine(configuration: unknown) {
  const envelope = z.object({ "product-bundles": z.unknown().optional() }).safeParse(configuration);
  if (!envelope.success || envelope.data["product-bundles"] === undefined) {
    return [];
  }
  const parsed = bundleLineConfigurationSchema.safeParse(envelope.data["product-bundles"]);
  if (!parsed.success) {
    return [{ label: "Product bundle", value: "Details unavailable" }];
  }
  const { productId, quantity, key, selection } = parsed.data;
  if (key === "$parent") {
    return [{ label: "Product bundle", value: `${productId} × ${quantity}` }];
  }
  const selected = selection.find((entry) => entry.key === key);
  return [
    {
      label: "Bundle component",
      value: selected ? `${key} · ${selected.quantity} per bundle` : `${key} · included`,
    },
  ];
}

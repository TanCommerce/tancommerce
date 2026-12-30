import { defineCollection, definePluginDefinition } from "@tanstack/cms-core/definition";
import type { JsonValue } from "@tanstack/cms-core/definition";
import { productBundleSchema } from "./rules.ts";

/** Normalize optional CMS number fields before validating the bundle. */
export function parseProductBundleDocument(doc: {
  currency?: JsonValue;
  baseAmount?: JsonValue;
  layout?: JsonValue;
  cartEditing?: JsonValue;
  minItems?: JsonValue;
  maxItems?: JsonValue;
  shipping?: JsonValue;
  components?: JsonValue;
}) {
  return productBundleSchema.parse({
    currency: doc.currency,
    baseAmount: doc.baseAmount,
    ...(doc.cartEditing !== undefined && doc.cartEditing !== null
      ? { cartEditing: doc.cartEditing }
      : null),
    ...(doc.layout !== undefined && doc.layout !== null && doc.layout !== ""
      ? { layout: doc.layout }
      : null),
    ...(doc.minItems !== null && doc.minItems !== undefined ? { minItems: doc.minItems } : null),
    // CMS number fields default to zero. Zero means no combined maximum.
    ...(doc.maxItems !== null && doc.maxItems !== undefined && doc.maxItems !== 0
      ? { maxItems: doc.maxItems }
      : null),
    ...(doc.shipping !== undefined &&
    doc.shipping !== null &&
    !(
      typeof doc.shipping === "object" &&
      !Array.isArray(doc.shipping) &&
      Object.keys(doc.shipping).length === 0
    )
      ? { shipping: doc.shipping }
      : null),
    components: doc.components,
  });
}

export const productBundleCollection = defineCollection({
  name: "product_bundle",
  label: "Product bundles",
  titleField: "title",
  access: {
    read: ["admin", "editor"],
    create: ["admin", "editor"],
    update: ["admin", "editor"],
    delete: ["admin", "editor"],
    publish: [],
  },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Bundle configuration must remain private.");
      }
      parseProductBundleDocument(doc);
    },
  },
  fields: [
    { name: "title", label: "Internal title", type: "text", required: true },
    { name: "productId", label: "Bundle product ID", type: "text", required: true },
    { name: "currency", label: "Currency code", type: "text", required: true },
    {
      name: "baseAmount",
      label: "Base price in minor units",
      type: "number",
      required: true,
      defaultValue: 0,
    },
    { name: "minItems", label: "Minimum combined items", type: "number" },
    {
      name: "maxItems",
      label: "Maximum combined items",
      type: "number",
      description: "Use 0 for no combined maximum.",
    },
    {
      name: "cartEditing",
      label: "Allow editing in cart",
      type: "boolean",
      defaultValue: false,
    },
    {
      name: "layout",
      label: "Storefront layout",
      type: "select",
      options: [
        { value: "standard", label: "Standard" },
        { value: "tabular", label: "Tabular" },
        { value: "grid", label: "Grid" },
      ],
      defaultValue: "standard",
    },
    {
      name: "shipping",
      label: "Bundle shipping",
      type: "json",
      description:
        'Use {"mode":"assembled","weight":"preserve"} or {"mode":"unassembled"}. Leave empty for existing behavior.',
    },
    {
      name: "components",
      label: "Bundled products",
      type: "json",
      input: "productBundleComponents",
      required: true,
      description:
        "Component definitions with stable keys, product and variant IDs, quantity limits and pricing.",
    },
  ],
});

export const productBundlesDefinition = definePluginDefinition({
  name: "tancommerce-product-bundles",
  collections: [productBundleCollection],
});

export { importWooProductBundle } from "./woo-import.ts";

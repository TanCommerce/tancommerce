import { defineCollection, definePluginDefinition } from "@tanstack/cms-core/definition";
import { productBundleSchema } from "./rules.ts";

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
      productBundleSchema.parse(doc.configuration);
    },
  },
  fields: [
    { name: "title", label: "Internal title", type: "text", required: true },
    { name: "productId", label: "Bundle product ID", type: "text", required: true },
    { name: "configuration", label: "Bundle configuration", type: "json", required: true },
  ],
});

export const productBundlesDefinition = definePluginDefinition({
  name: "tancommerce-product-bundles",
  collections: [productBundleCollection],
});

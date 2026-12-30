import { defineCollection, definePluginDefinition } from "@tanstack/cms-core/definition";
import { addOnGroupSchema } from "./rules.ts";
import { validateAddOnFields } from "./interchange.ts";

export const addOnGroupCollection = defineCollection({
  name: "product_add_on_group",
  label: "Product add-on groups",
  titleField: "name",
  access: {
    read: ["admin", "editor"],
    create: ["admin", "editor"],
    update: ["admin", "editor"],
    delete: ["admin", "editor"],
    publish: ["admin", "editor"],
  },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Product add-on configuration must remain private.");
      }
      if (
        doc.fields !== undefined &&
        doc.fields !== null &&
        !(Array.isArray(doc.fields) && doc.fields.length === 0)
      ) {
        validateAddOnFields(doc.fields);
      }
      if (doc.enabled) {
        const parsed = addOnGroupSchema.safeParse({
          id: "validation",
          name: doc.name,
          scope: doc.scope,
          ...(doc.productId ? { productId: doc.productId } : null),
          categoryIds: doc.categoryIds ?? [],
          excludeGlobal: doc.excludeGlobal ?? false,
          enabled: true,
          position: doc.position ?? 0,
          fields: doc.fields,
        });
        if (!parsed.success) {
          throw new Error("Product add-on configuration is invalid.");
        }
      }
    },
  },
  fields: [
    { name: "name", label: "Internal name", type: "text", required: true },
    {
      name: "scope",
      label: "Scope",
      type: "select",
      options: ["global", "product"],
      required: true,
    },
    { name: "productId", label: "Product ID for product groups", type: "text" },
    {
      name: "categoryIds",
      label: "Category IDs for global groups",
      type: "json",
      defaultValue: [],
    },
    {
      name: "excludeGlobal",
      label: "Exclude global groups for this product",
      type: "boolean",
      defaultValue: false,
    },
    { name: "enabled", label: "Enabled", type: "boolean", defaultValue: false },
    { name: "position", label: "Display order", type: "number", defaultValue: 0 },
    {
      name: "fields",
      label: "Field definitions",
      type: "json",
      input: "productAddOnFields",
      required: true,
      description:
        "Add-on fields with stable keys, types, required flags and optional prices. See the Product Add-Ons package guide.",
    },
  ],
});

export const productAddOnsDefinition = definePluginDefinition({
  name: "tancommerce-product-add-ons",
  collections: [addOnGroupCollection],
});

export {
  exportAddOnFields,
  importAddOnFields,
  mergeAddOnFields,
  validateAddOnFields,
} from "./interchange.ts";
export { importWooAddOnFields } from "./woo-import.ts";
export { importWooAddOnMeta } from "./woo-addon-meta.ts";

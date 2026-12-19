import { defineCollection, definePluginDefinition } from "@tanstack/cms-core/definition";

export const quantityRuleCollection = defineCollection({
  name: "quantity_rule",
  label: "Quantity rules",
  titleField: "title",
  isSingleton: true,
  access: {
    read: ["admin", "editor"],
    create: ["admin", "editor"],
    update: ["admin", "editor"],
    delete: ["admin", "editor"],
    publish: [],
  },
  fields: [
    { name: "title", label: "Title", type: "text", required: true },
    {
      name: "rules",
      label: "Rules",
      type: "array",
      fields: [
        {
          name: "scope",
          label: "Scope",
          type: "select",
          options: ["product", "variant"],
          required: true,
        },
        { name: "targetId", label: "Product or variant ID", type: "text", required: true },
        { name: "min", label: "Minimum", type: "number", defaultValue: 0 },
        { name: "max", label: "Maximum", type: "number", defaultValue: 0 },
        { name: "step", label: "Purchase multiple", type: "number", defaultValue: 0 },
        {
          name: "combineVariations",
          label: "Combine variations (product rules only)",
          description:
            "Apply this product rule to the summed quantity of all its selected variants.",
          type: "boolean",
          defaultValue: false,
        },
      ],
    },
  ],
});

export const minMaxQuantityDefinition = definePluginDefinition({
  name: "tancommerce-min-max-quantity",
  collections: [quantityRuleCollection],
});

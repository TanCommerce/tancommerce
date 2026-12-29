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
    // Quantity settings remain private to CMS staff because reads are still
    // limited to staff. TanStack CMS's commitDocument requires publish access
    // for an authenticated live write, including private configuration docs.
    publish: ["admin", "editor"],
  },
  fields: [
    { name: "title", label: "Title", type: "text", required: true },
    {
      name: "minOrderQuantity",
      label: "Minimum order quantity",
      description: "Minimum eligible item count required when reviewing checkout.",
      type: "number",
      defaultValue: 0,
    },
    {
      name: "maxOrderQuantity",
      label: "Maximum order quantity",
      description: "Maximum eligible item count allowed in the cart and at checkout.",
      type: "number",
      defaultValue: 0,
    },
    {
      name: "minOrderValue",
      label: "Minimum order merchandise value (minor units)",
      description:
        "Minimum value of eligible merchandise including product tax, before coupons and excluding shipping and fees. Zero disables the limit.",
      type: "number",
      defaultValue: 0,
    },
    {
      name: "maxOrderValue",
      label: "Maximum order merchandise value (minor units)",
      description:
        "Maximum value of eligible merchandise including product tax, before coupons and excluding shipping and fees. Zero disables the limit.",
      type: "number",
      defaultValue: 0,
    },
    {
      name: "orderValueCurrency",
      label: "Order value currency",
      description: "Three-letter currency required when either order value limit is enabled.",
      type: "text",
    },
    {
      name: "rules",
      label: "Rules",
      type: "array",
      fields: [
        {
          name: "scope",
          label: "Scope",
          type: "select",
          options: ["product", "variant", "category"],
          required: true,
        },
        {
          name: "targetId",
          label: "Product, variant, or category ID",
          type: "text",
          required: true,
        },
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
        {
          name: "excludeFromOrderRules",
          label: "Exclude product or variation from order rules",
          description:
            "Do not count this product or variation toward order quantity and value limits.",
          type: "boolean",
          defaultValue: false,
        },
        {
          name: "excludeFromCategoryRules",
          label: "Exclude product from category rules (product rules only)",
          description:
            "Exclude this product from category-level quantity rules. Product and variant rules still apply.",
          type: "boolean",
          defaultValue: false,
        },
        {
          name: "excludeFromCategoryGroupRules",
          label: "Exclude product or variation from category purchase multiples",
          description:
            "Exclude this product or variation from category Group of rules while retaining applicable category minimum and maximum rules.",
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

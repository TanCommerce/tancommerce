import { z } from "zod";
import { productBundleSchema } from "./rules.ts";

const id = z.int().positive();
const itemSchema = z.strictObject({
  id: id.optional(),
  bundled_item_id: id.optional(),
  product_id: id,
  menu_order: z.int().nonnegative().optional(),
  quantity_min: z.int().min(0).max(1000),
  quantity_max: z.int().min(0).max(1000),
  quantity_default: z.int().min(0).max(1000).optional(),
  priced_individually: z.boolean(),
  shipped_individually: z.boolean(),
  override_title: z.boolean().optional(),
  title: z.string().optional(),
  override_description: z.boolean().optional(),
  description: z.string().optional(),
  optional: z.boolean(),
  hide_thumbnail: z.boolean().optional(),
  discount: z.union([z.string().max(20), z.number().finite()]).optional(),
  override_variations: z.boolean().optional(),
  allowed_variations: z.array(id).max(100).optional(),
  override_default_variation_attributes: z.boolean().optional(),
  default_variation_attributes: z.array(z.json()).max(100).optional(),
  single_product_visibility: z.enum(["visible", "hidden"]).optional(),
  cart_visibility: z.enum(["visible", "hidden"]).optional(),
  order_visibility: z.enum(["visible", "hidden"]).optional(),
  single_product_price_visibility: z.enum(["visible", "hidden"]).optional(),
  cart_price_visibility: z.enum(["visible", "hidden"]).optional(),
  order_price_visibility: z.enum(["visible", "hidden"]).optional(),
  stock_status: z.string().optional(),
});
const productSchema = z.looseObject({
  type: z.literal("bundle"),
  bundle_virtual: z.boolean().optional(),
  bundle_layout: z.enum(["default", "tabular", "grid"]).optional(),
  bundle_add_to_cart_form_location: z.enum(["default", "after_summary"]).optional(),
  bundle_editable_in_cart: z.boolean().optional(),
  bundle_item_grouping: z.enum(["parent", "noindent", "none"]).optional(),
  bundle_min_size: z.int().min(0).max(1000).optional(),
  bundle_max_size: z.int().min(0).max(1000).optional(),
  bundle_stock_status: z.string().optional(),
  bundle_stock_quantity: z.int().nullable().optional(),
  bundled_by: z.array(id).optional(),
  bundled_items: z.array(itemSchema).min(1).max(100),
});
const optionsSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  baseAmount: z.int().nonnegative().safe(),
  products: z.record(z.string(), z.string().min(1).max(200)),
  variants: z.record(z.string(), z.string().min(1).max(200)).default({}),
  simpleVariants: z.record(z.string(), z.string().min(1).max(200)).default({}),
  shipping: z.strictObject({
    mode: z.enum(["assembled", "unassembled"]),
    weight: z.enum(["container", "preserve"]).optional(),
  }),
});

function discountBps(value: string | number | undefined) {
  const text = String(value ?? "0").trim() || "0";
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) {
    throw new Error("Unsupported bundle discount precision.");
  }
  const result = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (result > 10_000) {
    throw new Error("Bundle discount exceeds 100%.");
  }
  return result;
}

/**
 * Convert a WooCommerce REST product using explicit destination catalog mappings.
 * The destination parent price and shipping representation require merchant review.
 */
export function importWooProductBundle(input: unknown, options: unknown) {
  const source = productSchema.parse(input);
  const mapping = optionsSchema.parse(options);
  for (const key of Object.keys(source)) {
    if (key.startsWith("bundle_") && !Object.hasOwn(productSchema.shape, key)) {
      throw new Error("Unsupported WooCommerce bundle setting: " + key);
    }
  }
  if (
    source.bundle_virtual ||
    (source.bundle_add_to_cart_form_location &&
      source.bundle_add_to_cart_form_location !== "default") ||
    (source.bundle_item_grouping && source.bundle_item_grouping !== "parent")
  ) {
    throw new Error(
      "Virtual bundles, alternate form locations and grouping require manual review.",
    );
  }
  const keys = new Set<number>();
  const components = source.bundled_items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        (a.item.menu_order ?? a.index) - (b.item.menu_order ?? b.index) || a.index - b.index,
    )
    .map(({ item }) => {
      const sourceId = item.id ?? item.bundled_item_id;
      if (
        !sourceId ||
        (item.id && item.bundled_item_id && item.id !== item.bundled_item_id) ||
        keys.has(sourceId)
      ) {
        throw new Error("Missing or duplicate bundled item ID.");
      }
      keys.add(sourceId);
      const productId = mapping.products[String(item.product_id)];
      if (!productId) {
        throw new Error("Missing destination product mapping for " + item.product_id + ".");
      }
      if (
        item.override_title ||
        item.override_description ||
        item.hide_thumbnail ||
        item.override_default_variation_attributes ||
        item.default_variation_attributes?.length
      ) {
        throw new Error("Item presentation or default attribute overrides require manual review.");
      }
      const visibility = [
        item.single_product_visibility ?? "visible",
        item.cart_visibility ?? "visible",
        item.order_visibility ?? "visible",
      ];
      if (
        new Set(visibility).size !== 1 ||
        [
          item.single_product_price_visibility,
          item.cart_price_visibility,
          item.order_price_visibility,
        ].includes("hidden")
      ) {
        throw new Error("Context-specific visibility requires manual review.");
      }
      if (item.optional && item.quantity_min > 1) {
        throw new Error("Optional items with a minimum above one require manual review.");
      }
      if (item.shipped_individually && mapping.shipping.mode !== "assembled") {
        throw new Error("Individually shipped items require an assembled shipping mapping.");
      }
      const ids = item.allowed_variations ?? [];
      if ((!item.override_variations && ids.length) || (item.override_variations && !ids.length)) {
        throw new Error("Variation filtering requires an explicit nonempty selection.");
      }
      const variantIds = ids.map((variation) => {
        const mapped = mapping.variants[String(variation)];
        if (!mapped) {
          throw new Error("Missing destination variation mapping for " + variation + ".");
        }
        return mapped;
      });
      if (!visibility.includes("visible") && !variantIds.length) {
        const simpleVariant = mapping.simpleVariants[String(item.product_id)];
        if (!simpleVariant) {
          throw new Error("Hidden items require an explicit fixed destination variant.");
        }
        variantIds.push(simpleVariant);
      }
      const discount = discountBps(item.discount);
      return {
        key: "woo-" + sourceId,
        productId,
        ...(variantIds.length ? { variantIds } : null),
        min: item.optional ? 0 : item.quantity_min,
        max: item.quantity_max,
        defaultQuantity: item.quantity_default ?? (item.optional ? 0 : item.quantity_min),
        pricedIndividually: item.priced_individually,
        discountBps: discount,
        visible: visibility[0] === "visible",
        ...(item.shipped_individually ? { shippedIndividually: true } : null),
      };
    });
  return productBundleSchema.parse({
    currency: mapping.currency,
    baseAmount: mapping.baseAmount,
    layout:
      source.bundle_layout === "default" || !source.bundle_layout
        ? "standard"
        : source.bundle_layout,
    cartEditing: source.bundle_editable_in_cart ?? false,
    ...(source.bundle_min_size ? { minItems: source.bundle_min_size } : null),
    ...(source.bundle_max_size ? { maxItems: source.bundle_max_size } : null),
    shipping: mapping.shipping,
    components,
  });
}

import { expect, it } from "vite-plus/test";
import { importWooProductBundle } from "../src/woo-import.ts";
import { resolveProductBundle } from "../src/rules.ts";

const item = {
  id: 8,
  product_id: 12,
  quantity_min: 1,
  quantity_max: 3,
  priced_individually: true,
  shipped_individually: false,
  optional: true,
  discount: "12.50",
};
const source = {
  type: "bundle",
  bundle_layout: "tabular",
  bundle_editable_in_cart: true,
  bundle_min_size: 1,
  bundle_max_size: 3,
  bundled_items: [item],
};
const mapping = {
  currency: "USD",
  baseAmount: 100,
  products: { "12": "cups" },
  shipping: { mode: "unassembled" },
};

it("converts REST settings and resolves the mapped price and optional quantity", () => {
  const bundle = importWooProductBundle(source, mapping);
  expect(bundle).toMatchObject({
    layout: "tabular",
    cartEditing: true,
    minItems: 1,
    maxItems: 3,
    components: [
      { key: "woo-8", productId: "cups", min: 0, max: 3, defaultQuantity: 0, discountBps: 1250 },
    ],
  });
  expect(
    resolveProductBundle(
      bundle,
      [{ key: "woo-8", variantId: "cup", quantity: 2 }],
      [{ id: "cup", productId: "cups", productType: "simple", currency: "USD", unitAmount: 1000 }],
      1,
    ).amount,
  ).toBe(1850);
});

it("maps restricted variations only through explicit destination IDs", () => {
  const product = {
    ...source,
    bundled_items: [{ ...item, override_variations: true, allowed_variations: [42] }],
  };
  expect(() => importWooProductBundle(product, mapping)).toThrow("Missing destination variation");
  expect(
    importWooProductBundle(product, { ...mapping, variants: { "42": "blue" } }).components[0],
  ).toMatchObject({ variantIds: ["blue"] });
});

it("rejects ambiguous or unsupported settings rather than dropping them", () => {
  for (const change of [
    { optional: true, quantity_min: 2 },
    { override_title: true },
    { cart_visibility: "hidden" },
    { shipped_individually: true },
    { discount: "12.345" },
    { override_variations: true },
    { priced_individually: false },
  ]) {
    expect(() =>
      importWooProductBundle({ ...source, bundled_items: [{ ...item, ...change }] }, mapping),
    ).toThrow();
  }
  expect(() => importWooProductBundle({ ...source, bundle_virtual: true }, mapping)).toThrow();
  expect(() => importWooProductBundle({ ...source, bundle_unknown: true }, mapping)).toThrow();
  expect(() =>
    importWooProductBundle({ ...source, bundled_items: [item, item] }, mapping),
  ).toThrow();
  expect(() => importWooProductBundle(source, { ...mapping, products: {} })).toThrow();
});

it("requires a fixed destination variant for hidden included items", () => {
  const product = {
    ...source,
    bundled_items: [
      {
        ...item,
        optional: false,
        quantity_min: 1,
        quantity_max: 1,
        priced_individually: false,
        discount: "0",
        single_product_visibility: "hidden",
        cart_visibility: "hidden",
        order_visibility: "hidden",
      },
    ],
  };
  expect(() => importWooProductBundle(product, mapping)).toThrow("fixed destination variant");
  expect(
    importWooProductBundle(product, { ...mapping, simpleVariants: { "12": "cup" } }).components[0],
  ).toMatchObject({ visible: false, variantIds: ["cup"] });
});

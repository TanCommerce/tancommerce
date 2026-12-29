import { expect, it } from "vite-plus/test";
import {
  createProductBundleOrderPlan,
  productBundleSchema,
  resolveProductBundle,
} from "../src/rules.ts";
import type { BundleVariant } from "../src/rules.ts";

const definition = {
  currency: "USD",
  baseAmount: 500,
  minItems: 2,
  maxItems: 4,
  components: [
    {
      key: "cup",
      productId: "cups",
      variantIds: ["blue"],
      min: 1,
      max: 2,
      defaultQuantity: 1,
      pricedIndividually: true,
      discountBps: 1000,
    },
    {
      key: "extra",
      productId: "cups",
      variantIds: ["blue", "red"],
      min: 0,
      max: 2,
      defaultQuantity: 1,
      pricedIndividually: true,
    },
    {
      key: "lid",
      productId: "lids",
      variantIds: ["lid"],
      min: 1,
      max: 1,
      defaultQuantity: 1,
      pricedIndividually: false,
      visible: false,
    },
  ],
};
const variants: Array<BundleVariant> = [
  { id: "blue", productId: "cups", productType: "variable", currency: "USD", unitAmount: 1001 },
  { id: "red", productId: "cups", productType: "variable", currency: "USD", unitAmount: 1200 },
  { id: "lid", productId: "lids", productType: "simple", currency: "USD", unitAmount: 200 },
];
const selections = [
  { key: "cup", variantId: "blue", quantity: 1 },
  { key: "extra", variantId: "blue", quantity: 1 },
];

it("prices components from catalog facts and aggregates repeated stock across bundles", () => {
  expect(resolveProductBundle(definition, selections, variants, 3)).toEqual({
    currency: "USD",
    amount: (500 + 901 + 1001) * 3,
    components: [
      { key: "cup", variantId: "blue", quantity: 3, amount: 2703 },
      { key: "extra", variantId: "blue", quantity: 3, amount: 3003 },
      { key: "lid", variantId: "lid", quantity: 3, amount: 0 },
    ],
    stock: [
      { variantId: "blue", quantity: 6 },
      { variantId: "lid", quantity: 3 },
    ],
  });
});

it("rejects forged prices, missing required components, duplicate keys and disallowed variants", () => {
  expect(() =>
    resolveProductBundle(definition, [{ ...selections[0], price: 1 }], variants, 1),
  ).toThrow();
  expect(() => resolveProductBundle(definition, selections.slice(1), variants, 1)).toThrow();
  expect(() =>
    resolveProductBundle(definition, [...selections, selections[0]], variants, 1),
  ).toThrow();
  expect(() =>
    resolveProductBundle(
      definition,
      [{ ...selections[0], variantId: "red" }, ...selections.slice(1)],
      variants,
      1,
    ),
  ).toThrow();
  expect(() =>
    resolveProductBundle(
      definition,
      [...selections, { key: "unknown", variantId: "blue", quantity: 1 }],
      variants,
      1,
    ),
  ).toThrow();
});

it("rejects unavailable, mismatched currency and unsafe catalog prices", () => {
  expect(() => resolveProductBundle(definition, selections, variants.slice(1), 1)).toThrow();
  expect(() =>
    resolveProductBundle(
      definition,
      selections,
      variants.map((v) => ({ ...v, currency: "EUR" })),
      1,
    ),
  ).toThrow();
  expect(() =>
    resolveProductBundle(
      definition,
      selections,
      variants.map((v) => ({ ...v, unitAmount: Number.MAX_SAFE_INTEGER })),
      1000,
    ),
  ).toThrow();
  expect(() =>
    resolveProductBundle(definition, selections, [...variants, variants[0]], 1),
  ).toThrow();
});

it("rejects impossible limits and editable hidden components", () => {
  expect(productBundleSchema.safeParse({ ...definition, minItems: 100 }).success).toBe(false);
  expect(productBundleSchema.safeParse({ ...definition, maxItems: 1 }).success).toBe(false);
  expect(
    productBundleSchema.safeParse({
      ...definition,
      components: [{ ...definition.components[2], min: 0, max: 1 }],
    }).success,
  ).toBe(false);
  expect(() =>
    resolveProductBundle(
      definition,
      [...selections, { key: "lid", variantId: "lid", quantity: 0 }],
      variants,
      1,
    ),
  ).toThrow();
});

it("applies combined limits per bundle and rounds discounts once per component", () => {
  const more = selections.map((s) => (s.key === "cup" ? { ...s, quantity: 2 } : s));
  const result = resolveProductBundle(definition, more, variants, 2);
  expect(result.components[0]).toEqual({
    key: "cup",
    variantId: "blue",
    quantity: 4,
    amount: 3604,
  });
  expect(() =>
    resolveProductBundle(
      definition,
      more.map((s) => (s.key === "extra" ? { ...s, quantity: 2 } : s)),
      variants,
      1,
    ),
  ).toThrow();
});

it("preserves parent and child line amounts and hidden stock in an order plan", () => {
  const plan = createProductBundleOrderPlan(definition, selections, variants, 3);
  expect(plan.parent).toEqual({ quantity: 3, amount: 1500 });
  expect(plan.children).toEqual([
    { key: "cup", variantId: "blue", quantity: 3, amount: 2703, visible: true },
    { key: "extra", variantId: "blue", quantity: 3, amount: 3003, visible: true },
    { key: "lid", variantId: "lid", quantity: 3, amount: 0, visible: false },
  ]);
  expect(plan.parent.amount + plan.children.reduce((sum, line) => sum + line.amount, 0)).toBe(
    plan.amount,
  );
  expect(plan.stock).toEqual([
    { variantId: "blue", quantity: 6 },
    { variantId: "lid", quantity: 3 },
  ]);
});

it("restricts fixed attributes to hidden components with one variant", () => {
  const component = {
    ...definition.components[0],
    min: 1,
    max: 1,
    visible: false,
    pricedIndividually: false,
    discountBps: 0,
    fixedAttributeTermIds: ["blue"],
  };
  const withComponent = (value: object) => ({
    ...definition,
    minItems: 1,
    maxItems: 1,
    components: [value],
  });
  expect(productBundleSchema.safeParse(withComponent(component)).success).toBe(true);
  expect(
    productBundleSchema.safeParse(withComponent({ ...component, visible: true })).success,
  ).toBe(false);
  expect(
    productBundleSchema.safeParse(withComponent({ ...component, variantIds: ["a", "b"] })).success,
  ).toBe(false);
  expect(
    productBundleSchema.safeParse(
      withComponent({ ...component, fixedAttributeTermIds: ["blue", "blue"] }),
    ).success,
  ).toBe(false);
});

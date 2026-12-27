import { expect, it } from "vite-plus/test";
import type { CatalogProduct } from "tancommerce/catalog";
import { transformCatalogProductTaxDisplay } from "../src/catalog-tax-display.server.ts";

const product: CatalogProduct = {
  id: "external",
  productType: "external",
  title: "External",
  description: "",
  image: null,
  variants: [],
  external: {
    url: "https://seller.example/item",
    label: "Visit",
    price: { currency: "USD", amount: 2054 },
  },
};
const destination = { country: "US", region: "CA" };
const rates = [{ id: "ca", country: "US", region: "CA", priority: 1, rateBps: 1200 }];
function transform(taxStatus: "taxable" | "none") {
  const profiles = new Map([["external", { productId: "external", taxStatus, taxClass: "" }]]);
  return transformCatalogProductTaxDisplay(
    product,
    profiles,
    rates,
    new Set(),
    new Set(),
    destination,
    destination,
    "exclusive",
    "inclusive",
  );
}
it("presents the external listed price on the configured tax basis", () => {
  expect(transform("taxable").external?.price).toEqual({ currency: "USD", amount: 2300 });
  expect(transform("none").external?.price).toEqual({ currency: "USD", amount: 2054 });
  expect(product.external?.price?.amount).toBe(2054);
  expect(() =>
    transformCatalogProductTaxDisplay(
      product,
      new Map(),
      rates,
      new Set(),
      new Set(),
      destination,
      destination,
      "exclusive",
      "inclusive",
    ),
  ).toThrow();
});

it("converts both external sale and regular amounts on the same tax basis", () => {
  const saleProduct: CatalogProduct = {
    ...product,
    external: {
      ...product.external!,
      regularPrice: { currency: "USD", amount: 2500 },
      onSale: true,
      saleDates: { end: "2026-12-31T23:59:59+00:00" },
    },
  };
  const profiles = new Map([
    ["external", { productId: "external", taxStatus: "taxable" as const, taxClass: "" }],
  ]);
  const result = transformCatalogProductTaxDisplay(
    saleProduct,
    profiles,
    rates,
    new Set(),
    new Set(),
    destination,
    destination,
    "exclusive",
    "inclusive",
  );
  expect(result.external).toMatchObject({
    price: { currency: "USD", amount: 2300 },
    regularPrice: { currency: "USD", amount: 2800 },
    onSale: true,
    saleDates: { end: "2026-12-31T23:59:59+00:00" },
  });
  expect(saleProduct.external?.regularPrice?.amount).toBe(2500);
});

it("computes dynamic suffix amounts from the original price and each product tax profile", () => {
  const template = "{price_including_tax} incl / {price_excluding_tax} excl";
  const profiles = new Map([
    ["external", { productId: "external", taxStatus: "taxable" as const, taxClass: "" }],
  ]);
  const result = transformCatalogProductTaxDisplay(
    product,
    profiles,
    rates,
    new Set(),
    new Set(),
    destination,
    destination,
    "exclusive",
    "exclusive",
    template,
  );
  expect(result.external?.taxPriceSuffix).toEqual({
    template,
    includingTax: { currency: "USD", amount: 2300 },
    excludingTax: { currency: "USD", amount: 2054 },
  });
  expect(result.external?.price?.amount).toBe(2054);
  const nonTaxable = transformCatalogProductTaxDisplay(
    product,
    new Map([["external", { productId: "external", taxStatus: "none", taxClass: "" }]]),
    rates,
    new Set(),
    new Set(),
    destination,
    destination,
    "exclusive",
    "exclusive",
    template,
  );
  expect(nonTaxable.external?.taxPriceSuffix).toBeUndefined();
});

it("uses the base rate to remove included tax before applying the destination rate", () => {
  const result = transformCatalogProductTaxDisplay(
    { ...product, external: { ...product.external!, price: { currency: "EUR", amount: 12_000 } } },
    new Map([["external", { productId: "external", taxStatus: "taxable", taxClass: "" }]]),
    [
      { id: "gb", country: "GB", priority: 1, rateBps: 2000 },
      { id: "fr", country: "FR", priority: 1, rateBps: 1900 },
    ],
    new Set(),
    new Set(),
    { country: "FR" },
    { country: "GB" },
    "inclusive",
    "inclusive",
    "{price_including_tax} / {price_excluding_tax}",
  );
  expect(result.external?.taxPriceSuffix).toMatchObject({
    includingTax: { currency: "EUR", amount: 11_900 },
    excludingTax: { currency: "EUR", amount: 10_000 },
  });
});

it("uses each grouped child tax profile and variant price for suffixes", () => {
  const grouped: CatalogProduct = {
    id: "group",
    title: "Group",
    description: "",
    image: null,
    variants: [],
    groupedChildren: [
      {
        id: "taxed",
        title: "Taxed",
        description: "",
        image: null,
        variants: [{ id: "v1", sku: "A", price: { currency: "USD", amount: 1000 }, inStock: true }],
      },
      {
        id: "untaxed",
        title: "Untaxed",
        description: "",
        image: null,
        variants: [{ id: "v2", sku: "B", price: { currency: "USD", amount: 2000 }, inStock: true }],
      },
    ],
  };
  const result = transformCatalogProductTaxDisplay(
    grouped,
    new Map([
      ["taxed", { productId: "taxed", taxStatus: "taxable", taxClass: "" }],
      ["untaxed", { productId: "untaxed", taxStatus: "none", taxClass: "" }],
    ]),
    rates,
    new Set(),
    new Set(),
    destination,
    destination,
    "exclusive",
    "exclusive",
    "{price_including_tax}",
  );
  expect(result.groupedChildren?.[0]?.variants[0]?.taxPriceSuffix).toEqual({
    template: "{price_including_tax}",
    includingTax: { currency: "USD", amount: 1120 },
    excludingTax: { currency: "USD", amount: 1000 },
  });
  expect(result.groupedChildren?.[1]?.variants[0]?.taxPriceSuffix).toBeUndefined();
});

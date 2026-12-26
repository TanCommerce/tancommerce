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

import { expect, it } from "vite-plus/test";
import { displayCatalogTaxPrice } from "../src/tax-price-display.ts";

const destination = { country: "US", region: "CA" } as const;
const rates = [
  {
    id: "ca-standard",
    country: "US",
    region: "CA",
    priority: 1,
    rateBps: 1200,
    compound: false,
  },
];

it("shows the tax-inclusive amount for an exclusive catalog price", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 2054,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "exclusive",
      displayBasis: "inclusive",
      destination,
      rates,
    }),
  ).toBe(2300);
});

it("shows the tax-exclusive amount for an inclusive catalog price", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 2300,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "inclusive",
      displayBasis: "exclusive",
      destination,
      rates,
    }),
  ).toBe(2054);
});

it("uses the shop base rate before applying a destination rate to an inclusive catalog price", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 12_000,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "inclusive",
      displayBasis: "inclusive",
      baseDestination: { country: "GB" },
      destination: { country: "FR" },
      rates: [
        { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
        { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
      ],
    }),
  ).toBe(11_900);
});

it("shows the base-net amount for an exclusive display of an inclusive cross-location price", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 12_000,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "inclusive",
      displayBasis: "exclusive",
      baseDestination: { country: "GB" },
      destination: { country: "FR" },
      rates: [
        { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
        { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
      ],
    }),
  ).toBe(10_000);
});

it("does not transform prices when the configured display basis matches the catalog", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 2054,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "exclusive",
      displayBasis: "exclusive",
      destination,
      rates,
    }),
  ).toBe(2054);
});

it("does not add product tax for shipping-only or non-taxable products", () => {
  for (const taxStatus of ["shipping", "none"] as const) {
    expect(
      displayCatalogTaxPrice({
        amount: 2054,
        taxStatus,
        taxClass: "",
        priceBasis: "exclusive",
        displayBasis: "inclusive",
        destination,
        rates,
      }),
    ).toBe(2054);
  }
});

it("leaves the entered price unchanged when no location rate matches", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 2054,
      taxStatus: "taxable",
      taxClass: "",
      priceBasis: "exclusive",
      displayBasis: "inclusive",
      destination: { country: "CA", region: "ON" },
      rates,
    }),
  ).toBe(2054);
});

it("requires a published tax class before calculating a class-specific display", () => {
  expect(() =>
    displayCatalogTaxPrice({
      amount: 2054,
      taxStatus: "taxable",
      taxClass: "reduced",
      priceBasis: "exclusive",
      displayBasis: "inclusive",
      destination,
      rates,
      publishedTaxClasses: new Set(),
    }),
  ).toThrow("Catalog tax display class is not published");
});

it("shows a removed tax class at its entered amount without retained class rates", () => {
  expect(
    displayCatalogTaxPrice({
      amount: 10_000,
      taxStatus: "taxable",
      taxClass: "retired",
      priceBasis: "exclusive",
      displayBasis: "inclusive",
      destination,
      rates: [
        {
          id: "retired-rate",
          country: "US",
          region: "CA",
          priority: 1,
          rateBps: 2000,
          taxClass: "retired",
        },
      ],
      publishedTaxClasses: new Set(),
      removedTaxClasses: new Set(["retired"]),
    }),
  ).toBe(10_000);
});

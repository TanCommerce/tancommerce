import { expect, it } from "vite-plus/test";
import { calculateSingleRateTax } from "../src/index.ts";

it("calculates exclusive single-rate tax from integer minor units", () => {
  expect(
    calculateSingleRateTax({ priceAmount: 1000, rateBps: 1000, priceBasis: "exclusive" }),
  ).toEqual({
    netAmount: 1000,
    taxAmount: 100,
    grossAmount: 1100,
  });
});

it("extracts inclusive single-rate tax from an entered gross line price", () => {
  expect(
    calculateSingleRateTax({ priceAmount: 1100, rateBps: 1000, priceBasis: "inclusive" }),
  ).toEqual({
    netAmount: 1000,
    taxAmount: 100,
    grossAmount: 1100,
  });
});

it("rounds a half minor unit upward like the pinned WooCommerce line calculation", () => {
  expect(
    calculateSingleRateTax({ priceAmount: 5, rateBps: 1000, priceBasis: "exclusive" }),
  ).toEqual({
    netAmount: 5,
    taxAmount: 1,
    grossAmount: 6,
  });
});

it("rejects invalid money inputs and calculations that exceed safe minor units", () => {
  expect(() =>
    calculateSingleRateTax({ priceAmount: -1, rateBps: 1000, priceBasis: "exclusive" }),
  ).toThrow(RangeError);
  expect(() =>
    calculateSingleRateTax({ priceAmount: 1.5, rateBps: 1000, priceBasis: "exclusive" }),
  ).toThrow(RangeError);
  expect(() =>
    calculateSingleRateTax({ priceAmount: 1000, rateBps: -1, priceBasis: "exclusive" }),
  ).toThrow(RangeError);
  expect(() =>
    calculateSingleRateTax({
      priceAmount: Number.MAX_SAFE_INTEGER,
      rateBps: 1000,
      priceBasis: "exclusive",
    }),
  ).toThrow(RangeError);
});

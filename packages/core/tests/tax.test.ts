import { expect, it } from "vite-plus/test";
import { calculateRegularLineTax, calculateSingleRateTax } from "../src/index.ts";

it("calculates multiple regular tax rates against an exclusive line price", () => {
  expect(
    calculateRegularLineTax({ priceAmount: 1000, rateBps: [1000, 500], priceBasis: "exclusive" }),
  ).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 50],
    taxAmount: 150,
    grossAmount: 1150,
  });
});

it("extracts multiple regular tax rates from an inclusive line price", () => {
  expect(
    calculateRegularLineTax({ priceAmount: 1150, rateBps: [1000, 500], priceBasis: "inclusive" }),
  ).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 50],
    taxAmount: 150,
    grossAmount: 1150,
  });
});

it("rounds each regular rate to minor units separately", () => {
  expect(
    calculateRegularLineTax({ priceAmount: 5, rateBps: [1000, 500], priceBasis: "exclusive" }),
  ).toEqual({
    netAmount: 5,
    taxAmounts: [1, 0],
    taxAmount: 1,
    grossAmount: 6,
  });
});

it("rejects invalid regular tax rates and calculations outside safe minor units", () => {
  expect(() =>
    calculateRegularLineTax({ priceAmount: 1000, rateBps: [-1], priceBasis: "exclusive" }),
  ).toThrow(RangeError);
  expect(() =>
    calculateRegularLineTax({ priceAmount: 1000, rateBps: [1.5], priceBasis: "exclusive" }),
  ).toThrow(RangeError);
  expect(() =>
    calculateRegularLineTax({
      priceAmount: Number.MAX_SAFE_INTEGER,
      rateBps: [1000],
      priceBasis: "exclusive",
    }),
  ).toThrow(RangeError);
});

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

import { expect, it } from "vite-plus/test";
import { calculateLineTax, calculateRegularLineTax, calculateSingleRateTax } from "../src/index.ts";

it("calculates regular and compound rates on an exclusive line in rate order", () => {
  expect(
    calculateLineTax({
      priceAmount: 1000,
      rates: [
        { rateBps: 1000, compound: false },
        { rateBps: 500, compound: true },
      ],
      priceBasis: "exclusive",
    }),
  ).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 55],
    taxAmount: 155,
    grossAmount: 1155,
  });
});

it("extracts regular and compound rates from an inclusive line", () => {
  expect(
    calculateLineTax({
      priceAmount: 1155,
      rates: [
        { rateBps: 1000, compound: false },
        { rateBps: 500, compound: true },
      ],
      priceBasis: "inclusive",
    }),
  ).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 55],
    taxAmount: 155,
    grossAmount: 1155,
  });
});

it("calculates multiple compound rates with input-order results", () => {
  const rates = [
    { rateBps: 1000, compound: false },
    { rateBps: 500, compound: true },
    { rateBps: 200, compound: true },
  ];

  expect(calculateLineTax({ priceAmount: 1000, rates, priceBasis: "exclusive" })).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 55, 23],
    taxAmount: 178,
    grossAmount: 1178,
  });
  expect(calculateLineTax({ priceAmount: 1178, rates, priceBasis: "inclusive" })).toEqual({
    netAmount: 1000,
    taxAmounts: [100, 55, 23],
    taxAmount: 178,
    grossAmount: 1178,
  });
});

it("retains fractional intermediate tax until each rate rounds to minor units", () => {
  expect(
    calculateLineTax({
      priceAmount: 9,
      rates: [
        { rateBps: 1000, compound: false },
        { rateBps: 500, compound: true },
      ],
      priceBasis: "exclusive",
    }),
  ).toEqual({
    netAmount: 9,
    taxAmounts: [1, 0],
    taxAmount: 1,
    grossAmount: 10,
  });
  expect(
    calculateLineTax({
      priceAmount: 53,
      rates: [
        { rateBps: 1000, compound: false },
        { rateBps: 500, compound: true },
        { rateBps: 200, compound: true },
      ],
      priceBasis: "inclusive",
    }),
  ).toEqual({
    netAmount: 46,
    taxAmounts: [4, 2, 1],
    taxAmount: 7,
    grossAmount: 53,
  });
  const smallRates = [
    { rateBps: 3333, compound: false },
    { rateBps: 2500, compound: true },
    { rateBps: 1250, compound: true },
  ];
  expect(calculateLineTax({ priceAmount: 2, rates: smallRates, priceBasis: "exclusive" })).toEqual({
    netAmount: 2,
    taxAmounts: [1, 1, 0],
    taxAmount: 2,
    grossAmount: 4,
  });
  expect(calculateLineTax({ priceAmount: 3, rates: smallRates, priceBasis: "inclusive" })).toEqual({
    netAmount: 1,
    taxAmounts: [1, 1, 0],
    taxAmount: 2,
    grossAmount: 3,
  });
});

it("rejects invalid compound tax inputs and unsafe totals", () => {
  expect(() =>
    calculateLineTax({
      priceAmount: 1000,
      rates: [{ rateBps: -1, compound: true }],
      priceBasis: "exclusive",
    }),
  ).toThrow(RangeError);
  expect(() =>
    calculateLineTax({
      priceAmount: Number.MAX_SAFE_INTEGER,
      rates: [
        { rateBps: 1000, compound: false },
        { rateBps: 1000, compound: true },
      ],
      priceBasis: "exclusive",
    }),
  ).toThrow(RangeError);
});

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

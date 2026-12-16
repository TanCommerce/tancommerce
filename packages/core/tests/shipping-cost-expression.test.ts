import { expect, it } from "vite-plus/test";
import {
  evaluateShippingCostExpression,
  isSupportedShippingCostExpression,
} from "../src/shipping-cost-expression.ts";

it("matches WooCommerce quantity-based flat-rate examples", () => {
  expect(
    [1, 2, 3].map((quantity) =>
      evaluateShippingCostExpression("10 + (2 * [qty])", {
        quantity,
        costMinor: 0,
        currency: "USD",
      }),
    ),
  ).toEqual([1200, 1400, 1600]);
});

it("matches WooCommerce percentage flat-rate examples and fee bounds", () => {
  const percentage = '10 + [fee percent="10"]';
  expect(
    [10, 20, 30].map((dollars) =>
      evaluateShippingCostExpression(percentage, {
        quantity: 1,
        costMinor: dollars * 100,
        currency: "USD",
      }),
    ),
  ).toEqual([1100, 1200, 1300]);

  const minimum = '10 + [fee percent="10" min_fee="4"]';
  expect(
    [20, 26, 42, 54].map((dollars) =>
      evaluateShippingCostExpression(minimum, {
        quantity: 1,
        costMinor: dollars * 100,
        currency: "USD",
      }),
    ),
  ).toEqual([1400, 1400, 1420, 1540]);

  expect(
    evaluateShippingCostExpression('[fee percent="50" min_fee="2" max_fee="6"]', {
      quantity: 1,
      costMinor: 2000,
      currency: "USD",
    }),
  ).toBe(600);
});

it("rounds decimal literals and percentage fees to the currency minor unit", () => {
  expect(
    evaluateShippingCostExpression("10.005", {
      quantity: 1,
      costMinor: 0,
      currency: "USD",
    }),
  ).toBe(1001);
  expect(
    evaluateShippingCostExpression('[fee percent="10"]', {
      quantity: 1,
      costMinor: 2005,
      currency: "USD",
    }),
  ).toBe(201);
});

it("accepts locale decimal separators in arithmetic and fee attributes", () => {
  expect(
    [2, 3].map((quantity) =>
      evaluateShippingCostExpression("10,50 + (2,25 * [qty])", {
        quantity,
        costMinor: 0,
        currency: "USD",
      }),
    ),
  ).toEqual([1500, 1725]);

  expect(
    evaluateShippingCostExpression('1,5 + 2.5 + [fee percent="7,5" min_fee="0,50"]', {
      quantity: 1,
      costMinor: 1000,
      currency: "USD",
    }),
  ).toBe(475);

  expect(
    evaluateShippingCostExpression('[fee percent="75" max_fee="1,25"]', {
      quantity: 1,
      costMinor: 1000,
      currency: "USD",
    }),
  ).toBe(125);
});

it("accepts only bounded arithmetic and known placeholders", () => {
  expect(isSupportedShippingCostExpression("2.50 * [qty] + [cost]")).toBe(true);
  expect(isSupportedShippingCostExpression("1,5 + 2.5")).toBe(true);
  expect(isSupportedShippingCostExpression("1.234,56")).toBe(false);
  expect(isSupportedShippingCostExpression("1,234.56")).toBe(false);
  expect(isSupportedShippingCostExpression("[weight] * 2")).toBe(true);
  expect(isSupportedShippingCostExpression("[qty] + process.exit()")).toBe(false);
  expect(isSupportedShippingCostExpression("1 2")).toBe(false);
  expect(isSupportedShippingCostExpression("1(2)")).toBe(false);
  expect(isSupportedShippingCostExpression('[fee percent="10" unknown="1"]')).toBe(false);
  expect(isSupportedShippingCostExpression("2 / 0")).toBe(false);
  expect(
    evaluateShippingCostExpression("2 / 0", { quantity: 1, costMinor: 0, currency: "USD" }),
  ).toBeNull();
});

it("matches WooCommerce weight formula and independent min/max placeholder bounds", () => {
  const baseContext = { quantity: 1, costMinor: 0, currency: "USD", weight: 1.5 };
  expect(evaluateShippingCostExpression("2 * [weight]", baseContext)).toBe(300);
  expect(evaluateShippingCostExpression('[weight min="2" max="4"] * 2', baseContext)).toBe(400);
  expect(
    evaluateShippingCostExpression('[weight min="0" max="1"] * 2', {
      ...baseContext,
      weight: 3,
    }),
  ).toBe(200);
  expect(evaluateShippingCostExpression("10 * [weight]", { ...baseContext, weight: 0 })).toBe(0);
  expect(evaluateShippingCostExpression("10 * [weight]", { ...baseContext, weight: -5 })).toBe(0);
  expect(
    evaluateShippingCostExpression("1000000 * [weight]", {
      ...baseContext,
      weight: 0.0000001,
    }),
  ).toBe(0);
  expect(
    evaluateShippingCostExpression("1000000 * [weight]", {
      ...baseContext,
      weight: 1e-100,
    }),
  ).toBe(0);
  expect(
    evaluateShippingCostExpression("100 * [weight]", {
      ...baseContext,
      weight: 0.1 + 0.2,
    }),
  ).toBe(3000);
  expect(
    evaluateShippingCostExpression("[weight]", {
      quantity: 1,
      costMinor: 0,
      currency: "USD",
    }),
  ).toBeNull();
  expect(isSupportedShippingCostExpression("2 * [weight]")).toBe(true);
  expect(isSupportedShippingCostExpression('[weight min="3" max="2"]')).toBe(false);
  expect(isSupportedShippingCostExpression('[weight min="-1"]')).toBe(false);
  expect(isSupportedShippingCostExpression('[weight min="1,5"]')).toBe(false);
  expect(isSupportedShippingCostExpression('[weight limit="2"]')).toBe(false);
});

it("rejects negative and overflowing payable rates", () => {
  expect(
    evaluateShippingCostExpression("[qty] - 2", {
      quantity: 1,
      costMinor: 0,
      currency: "USD",
    }),
  ).toBeNull();
  expect(
    evaluateShippingCostExpression("999999999999999 * 999999999999999", {
      quantity: 1,
      costMinor: 0,
      currency: "USD",
    }),
  ).toBeNull();
});

// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { buildCheckoutTaxDisplayLines, CheckoutTaxRows } from "../src/tax-display.tsx";

afterEach(cleanup);

const breakdown = {
  lines: [
    {
      taxes: [
        { rateId: "vat", amount: 180 },
        { rateId: "city", amount: 30 },
      ],
    },
    { taxes: [{ rateId: "vat", amount: 220 }] },
  ],
  shipping: { taxes: [{ rateId: "vat", amount: 70 }] },
};

it("itemizes checkout tax by published rate name and includes shipping tax", () => {
  expect(
    buildCheckoutTaxDisplayLines({
      total: 500,
      display: "itemized",
      breakdown,
      names: [
        { rateId: "vat", name: "Value added tax" },
        { rateId: "city", name: "Local tax" },
      ],
    }),
  ).toEqual([
    { label: "Value added tax", amount: 470 },
    { label: "Local tax", amount: 30 },
  ]);
});

it("uses one total when configured or when a breakdown is missing or inconsistent", () => {
  expect(buildCheckoutTaxDisplayLines({ total: 500, display: "single", breakdown })).toEqual([
    { label: "Tax", amount: 500 },
  ]);
  expect(buildCheckoutTaxDisplayLines({ total: 500, display: "itemized" })).toEqual([
    { label: "Tax", amount: 500 },
  ]);
  expect(
    buildCheckoutTaxDisplayLines({
      total: 500,
      display: "itemized",
      breakdown: { ...breakdown, shipping: { taxes: [] } },
    }),
  ).toEqual([{ label: "Tax", amount: 500 }]);
  expect(
    buildCheckoutTaxDisplayLines({
      total: 500,
      display: "itemized",
      breakdown,
      names: [{ rateId: "vat", name: "Value added tax" }],
    }),
  ).toEqual([{ label: "Tax", amount: 500 }]);
});

it("renders merchant tax names as text", () => {
  const lines = buildCheckoutTaxDisplayLines({
    total: 500,
    display: "itemized",
    breakdown: { lines: [{ taxes: [{ rateId: "vat", amount: 500 }] }], shipping: { taxes: [] } },
    names: [{ rateId: "vat", name: '<img src=x onerror="alert(1)">' }],
  });
  const { container } = render(
    createElement("dl", null, createElement(CheckoutTaxRows, { currency: "USD", lines })),
  );

  expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeTruthy();
  expect(container.querySelector("img")).toBeNull();
});

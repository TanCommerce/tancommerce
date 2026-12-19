// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import {
  buildCheckoutTaxDisplayLines,
  buildCheckoutTaxPriceDisplay,
  CheckoutFeeRows,
  CheckoutTaxRows,
} from "../src/tax-display.tsx";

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

const fee = {
  id: "service-fee",
  name: "Service fee",
  amount: 100,
  taxable: true,
  taxClass: "",
  taxes: [{ rateId: "vat", amount: 20 }],
  taxAmount: 20,
  grossAmount: 120,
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

it("includes trusted fee taxes when presenting itemized tax", () => {
  expect(
    buildCheckoutTaxDisplayLines({
      total: 520,
      display: "itemized",
      breakdown: { ...breakdown, taxAmount: 520 },
      fees: [fee],
      names: [
        { rateId: "vat", name: "Value added tax" },
        { rateId: "city", name: "Local tax" },
      ],
    }),
  ).toEqual([
    { label: "Value added tax", amount: 490 },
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

it("renders fee names as escaped text", () => {
  const maliciousFee = { ...fee, name: '<img src=x onerror="alert(1)">' };
  const { container } = render(
    createElement(
      "dl",
      null,
      createElement(CheckoutFeeRows, {
        currency: "USD",
        fees: [maliciousFee],
        amounts: { [fee.id]: fee.grossAmount },
        available: true,
      }),
    ),
  );

  expect(screen.getByText('Fee: <img src=x onerror="alert(1)">')).toBeTruthy();
  expect(container.querySelector("img")).toBeNull();
});

it("converts cart prices from the trusted quote breakdown without changing its payable total", () => {
  const detailedBreakdown = {
    priceBasis: "exclusive" as const,
    lines: [
      {
        variantId: "mug",
        amount: 2054,
        netAmount: 2054,
        grossAmount: 2300,
        taxAmount: 246,
        taxes: [{ rateId: "ca", amount: 246 }],
      },
    ],
    shipping: {
      amount: 1000,
      netAmount: 1000,
      grossAmount: 1120,
      taxAmount: 120,
      taxes: [{ rateId: "ca", amount: 120 }],
    },
    taxAmount: 366,
  };
  expect(
    buildCheckoutTaxPriceDisplay({
      displayBasis: "inclusive",
      priceBasis: "exclusive",
      items: [{ variantId: "mug", lineSubtotal: 2054 }],
      shippingAmount: 1000,
      taxAmount: 366,
      breakdown: detailedBreakdown,
    }),
  ).toEqual({
    available: true,
    lineAmounts: new Map([["mug", 2300]]),
    shippingAmount: 1120,
    feeAmounts: new Map(),
  });
});

it("converts fee display amounts with the same tax basis while reconciling total tax", () => {
  const detailedBreakdown = {
    priceBasis: "exclusive" as const,
    lines: [
      {
        variantId: "mug",
        amount: 2054,
        netAmount: 2054,
        grossAmount: 2300,
        taxAmount: 246,
        taxes: [{ rateId: "ca", amount: 246 }],
      },
    ],
    shipping: {
      amount: 1000,
      netAmount: 1000,
      grossAmount: 1120,
      taxAmount: 120,
      taxes: [{ rateId: "ca", amount: 120 }],
    },
    taxAmount: 386,
  };
  expect(
    buildCheckoutTaxPriceDisplay({
      displayBasis: "inclusive",
      priceBasis: "exclusive",
      items: [{ variantId: "mug", lineSubtotal: 2054 }],
      shippingAmount: 1000,
      fees: [fee],
      taxAmount: 386,
      breakdown: detailedBreakdown,
    }),
  ).toEqual({
    available: true,
    lineAmounts: new Map([["mug", 2300]]),
    shippingAmount: 1120,
    feeAmounts: new Map([["service-fee", 120]]),
  });
});

it("fails closed when a tax-basis conversion cannot reconcile the quote", () => {
  expect(
    buildCheckoutTaxPriceDisplay({
      displayBasis: "inclusive",
      priceBasis: "exclusive",
      items: [{ variantId: "mug", lineSubtotal: 2054 }],
      shippingAmount: 1000,
      taxAmount: 366,
    }).available,
  ).toBe(false);
});

it("keeps entered line amounts available when the display basis already matches", () => {
  expect(
    buildCheckoutTaxPriceDisplay({
      displayBasis: "exclusive",
      priceBasis: "exclusive",
      items: [{ variantId: "mug", lineSubtotal: 2054 }],
      shippingAmount: 0,
      taxAmount: 246,
    }),
  ).toMatchObject({
    available: true,
    lineAmounts: new Map([["mug", 2054]]),
    shippingAmount: 0,
  });
});

it("labels the tax amount as already included in inclusive display prices", () => {
  const { container } = render(
    createElement(
      "dl",
      null,
      createElement(CheckoutTaxRows, {
        currency: "USD",
        lines: [{ label: "Tax", amount: 246 }],
        inclusive: true,
      }),
    ),
  );
  expect(container.textContent).toContain("Tax included in prices");
});

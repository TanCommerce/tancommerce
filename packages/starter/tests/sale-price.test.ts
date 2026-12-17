// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { SalePrice } from "../src/sale-price.tsx";

afterEach(cleanup);

it("shows both regular and sale amounts with semantic price markup", () => {
  const { container } = render(
    createElement(SalePrice, {
      price: { amount: 3500, currency: "USD" },
      regularPrice: { amount: 5000, currency: "USD" },
    }),
  );
  expect(screen.getByText("Regular price").nextElementSibling?.tagName).toBe("DEL");
  expect(screen.getByText("$50.00").tagName).toBe("DEL");
  expect(screen.getByText("Sale price").nextElementSibling?.tagName).toBe("INS");
  expect(screen.getByText("$35.00").tagName).toBe("INS");
  expect(container.textContent).toContain("Regular price");
  expect(container.textContent).toContain("Sale price");
});

it("shows one amount when the product has no active sale", () => {
  const { container } = render(
    createElement(SalePrice, { price: { amount: 5000, currency: "USD" } }),
  );
  expect(container.textContent).toBe("$50.00");
  expect(container.querySelector("del, ins")).toBeNull();
});

it("appends the configured literal suffix as escaped text", () => {
  const { container } = render(
    createElement(SalePrice, {
      price: { amount: 5000, currency: "USD" },
      suffix: '<img src=x onerror="alert(1)">',
    }),
  );
  expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  expect(container.querySelector("img")).toBeNull();
});

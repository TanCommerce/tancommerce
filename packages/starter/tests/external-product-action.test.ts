// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { ExternalProductAction } from "../src/external-product-action.tsx";

afterEach(cleanup);

it("shows a merchant's outbound action and informational price", () => {
  render(
    createElement(ExternalProductAction, {
      product: {
        variants: [],
        external: {
          url: "https://seller.example/item",
          label: "Buy elsewhere",
          price: { currency: "USD", amount: 1250 },
        },
      },
    }),
  );
  expect(screen.getByRole("link", { name: "Buy elsewhere" }).getAttribute("href")).toBe(
    "https://seller.example/item",
  );
  expect(screen.getByText("$12.50")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /add to cart/i })).toBeNull();
});

it("does not render a link for an unavailable legacy destination", () => {
  render(
    createElement(ExternalProductAction, {
      product: { variants: [], external: { url: null, label: "Visit product" } },
    }),
  );
  expect(screen.getByText("External product unavailable")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: /add to cart/i })).toBeNull();
});

it("does nothing for an older catalog product without an external projection", () => {
  const { container } = render(createElement(ExternalProductAction, { product: { variants: [] } }));
  expect(container.childElementCount).toBe(0);
});

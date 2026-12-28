// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { GroupedProductOptions } from "../src/grouped-product-options.tsx";

afterEach(cleanup);

const groupedProduct = {
  id: "breakfast",
  title: "Breakfast set",
  groupedChildren: [
    {
      id: "cup",
      title: "Stoneware cup",
      description: "A handmade cup",
      image: null,
      variants: [
        {
          id: "cup-sand",
          sku: "CUP-SAND",
          price: { currency: "USD" as const, amount: 1800 },
          inStock: true,
        },
      ],
    },
    {
      id: "saucer",
      title: "Matching saucer",
      description: "",
      image: null,
      variants: [
        {
          id: "saucer-oos",
          sku: "SAUCER",
          price: { currency: "USD" as const, amount: 900 },
          inStock: false,
        },
      ],
    },
  ],
};

it("shows grouped children in order with selectable in-stock variants", () => {
  render(createElement(GroupedProductOptions, { product: groupedProduct }));
  const list = screen.getByRole("list");
  const children = within(list).getAllByRole("listitem");
  expect(children.map((child) => child.textContent)).toEqual([
    expect.stringContaining("Stoneware cup"),
    expect.stringContaining("Matching saucer"),
  ]);
  expect(screen.getByRole("spinbutton", { name: "Quantity" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add selected products to cart" })).toBeTruthy();
  expect(within(children[1]).queryByRole("spinbutton")).toBeNull();
  expect(screen.getByText("$18.00")).toBeTruthy();
  expect(screen.getByText("$9.00")).toBeTruthy();
});

it("explains when no eligible children are available", () => {
  render(
    createElement(GroupedProductOptions, {
      product: { id: "empty", title: "Empty", groupedChildren: [] },
    }),
  );
  expect(screen.getByRole("status").textContent).toContain("No products are currently available");
  expect(screen.queryByRole("button", { name: /Add .* to cart/ })).toBeNull();
});

it("shows public quantity guidance beside grouped variants", () => {
  render(
    createElement(GroupedProductOptions, {
      product: groupedProduct,
      quantityGuidance: {
        "cup-sand": { min: 2, max: 4, step: null },
      },
    }),
  );
  expect(screen.getByText("Item quantity · minimum 2, maximum 4")).toBeTruthy();
  expect(screen.getAllByText(/Item quantity/)).toHaveLength(1);
});

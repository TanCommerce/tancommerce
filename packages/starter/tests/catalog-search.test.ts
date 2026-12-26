// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { CatalogSearch } from "../src/catalog-search.tsx";

afterEach(cleanup);

it("offers newest sorting only when the installed catalog supports it", () => {
  const { unmount } = render(createElement(CatalogSearch, { search: "", orderingAvailable: true }));
  expect(screen.queryByRole("option", { name: "Newest first" })).toBeNull();
  unmount();
  render(
    createElement(CatalogSearch, {
      search: "",
      orderingAvailable: true,
      dateOrderingAvailable: true,
      order: "date-desc",
    }),
  );
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort products" }).value).toBe(
    "date-desc",
  );
});

it("offers popularity sorting only when the installed catalog supports it", () => {
  const { unmount } = render(createElement(CatalogSearch, { search: "", orderingAvailable: true }));
  expect(screen.queryByRole("option", { name: "Popularity" })).toBeNull();
  unmount();
  render(
    createElement(CatalogSearch, {
      search: "",
      orderingAvailable: true,
      popularityOrderingAvailable: true,
      order: "popularity",
    }),
  );
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort products" }).value).toBe(
    "popularity",
  );
});

it("lets a shopper submit a product search and clear an existing search", () => {
  render(createElement(CatalogSearch, { search: "mug" }));
  const input = screen.getByRole("searchbox", { name: "Search products" });
  fireEvent.change(input, { target: { value: "stoneware" } });
  expect(screen.getByRole("search")).toBeTruthy();
  const form = document.querySelector("form");
  if (!form) {
    throw new Error("The search control must be a form");
  }
  let submitted: FormData | undefined;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitted = new FormData(form);
  });
  fireEvent.submit(form);
  expect(submitted?.get("q")).toBe("stoneware");
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe("/#shop");
});

it("combines a category with the search and preserves it when clearing the query", () => {
  render(
    createElement(CatalogSearch, {
      search: "mug",
      category: "table ware",
      categories: [{ id: "table ware", name: "Tableware" }],
    }),
  );
  const form = screen.getByRole<HTMLFormElement>("search");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Category" }).value).toBe(
    "table ware",
  );
  expect(new FormData(form).get("category")).toBe("table ware");
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?category=table%20ware#shop",
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "" } });
  expect(new FormData(form).get("category")).toBe("");
});

it("identifies an unavailable selected category rather than displaying all categories as selected", () => {
  render(createElement(CatalogSearch, { search: "", category: "missing", categories: [] }));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Category" }).value).toBe(
    "missing",
  );
  expect(screen.getByRole("option", { name: "Unavailable category" })).toBeTruthy();
  expect(new FormData(screen.getByRole<HTMLFormElement>("search")).get("category")).toBe("missing");
});

it("requires a currency and ordered valid bounds for price filters", () => {
  render(createElement(CatalogSearch, { search: "", filtersAvailable: true }));
  const form = screen.getByRole<HTMLFormElement>("search");
  const min = screen.getByRole<HTMLInputElement>("textbox", { name: "Minimum price" });
  const max = screen.getByRole<HTMLInputElement>("textbox", { name: "Maximum price" });
  fireEvent.change(min, { target: { value: "2.00" } });
  expect(fireEvent.submit(form)).toBe(false);
  expect(min.validationMessage).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Price currency" }), {
    target: { value: "USD" },
  });
  fireEvent.change(max, { target: { value: "1.00" } });
  expect(fireEvent.submit(form)).toBe(false);
  expect(max.validationMessage).toBeTruthy();
  fireEvent.change(max, { target: { value: "3.00" } });
  expect(fireEvent.submit(form)).toBe(true);
});

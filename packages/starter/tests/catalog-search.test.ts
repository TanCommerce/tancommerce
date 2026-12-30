// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CatalogSearch } from "../src/catalog-search.tsx";
import { parseStoreSearch, stringifyStoreSearch } from "../src/store-search.ts";

afterEach(cleanup);

it("updates filter inputs when navigation restores a previous search", () => {
  const { rerender } = render(createElement(CatalogSearch, { search: "mug" }));
  fireEvent.change(screen.getByLabelText("Search products"), { target: { value: "unsaved" } });
  rerender(createElement(CatalogSearch, { search: "plate" }));
  expect(screen.getByLabelText<HTMLInputElement>("Search products").value).toBe("plate");
});

it("preserves repeated filters when navigating and sharing the catalog URL", () => {
  const search = {
    categoryIds: ["001", "two"],
    tagIds: ["tag"],
    attributeTermIds: ["red", "blue"],
    availability: ["in-stock", "out-of-stock"],
    q: "00123",
    minPrice: "10",
    maxPrice: "20",
    currency: "USD",
  };
  expect(parseStoreSearch(stringifyStoreSearch(search))).toEqual(search);
  expect(parseStoreSearch("?categoryIds=%5B%22001%22%2C%22two%22%5D").categoryIds).toEqual([
    "001",
    "two",
  ]);
  const onSearch = vi.fn();
  render(
    createElement(CatalogSearch, {
      search: "mug",
      multiSelectAvailable: true,
      categories: [
        { id: "001", name: "One" },
        { id: "two", name: "Two" },
      ],
      categoryIds: search.categoryIds,
      onSearch,
    }),
  );
  fireEvent.submit(screen.getByRole("search"));
  const query = new URLSearchParams(onSearch.mock.calls[0][0]);
  expect(query.getAll("categoryIds")).toEqual(search.categoryIds);
  expect(query.get("q")).toBe("mug");
});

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

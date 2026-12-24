// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { CatalogPagination, CatalogReset } from "../src/catalog-pagination.tsx";
import { CatalogSearch } from "../src/catalog-search.tsx";

afterEach(cleanup);

it("preserves filters and ordering across page links", () => {
  render(
    createElement(CatalogPagination, {
      page: 2,
      pageCount: 3,
      q: "blue mug",
      category: "cups",
      order: "title-desc",
    }),
  );
  expect(screen.getByRole("navigation", { name: "Catalog pages" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Previous page" }).getAttribute("href")).toBe(
    "/?q=blue%20mug&category=cups&order=title-desc&page=1#shop",
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=blue%20mug&category=cups&order=title-desc&page=3#shop",
  );
});

it("provides a direct route to the first page for an out-of-range request", () => {
  render(
    createElement(CatalogPagination, {
      page: 99,
      pageCount: 3,
      q: "",
      category: "",
      order: "menu-order",
    }),
  );
  expect(screen.getByRole("link", { name: "First page" }).getAttribute("href")).toBe(
    "/?page=1#shop",
  );
});

it("lets an unsupported browsing request reset while preserving search and category", () => {
  render(createElement(CatalogReset, { q: "blue mug", category: "cups" }));
  expect(screen.getByRole("link", { name: "Reset browsing" }).getAttribute("href")).toBe(
    "/?q=blue%20mug&category=cups#shop",
  );
});

it("submits ordering with search and resets pagination", () => {
  render(
    createElement(CatalogSearch, {
      search: "mug",
      category: "cups",
      categories: [{ id: "cups", name: "Cups" }],
      order: "title-desc",
      orderingAvailable: true,
    }),
  );
  const form = screen.getByRole<HTMLFormElement>("search");
  fireEvent.change(screen.getByRole("combobox", { name: "Sort products" }), {
    target: { value: "title-asc" },
  });
  const data = new FormData(form);
  expect(data.get("order")).toBe("title-asc");
  expect(data.get("category")).toBe("cups");
  expect(data.has("page")).toBe(false);
});

it("offers low-to-high and high-to-low price ordering to shoppers", () => {
  render(
    createElement(CatalogSearch, {
      search: "mug",
      category: "cups",
      categories: [{ id: "cups", name: "Cups" }],
      order: "price-desc",
      orderingAvailable: true,
    }),
  );
  const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort products" });
  expect(screen.getByRole("option", { name: "Price: low to high" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Price: high to low" })).toBeTruthy();
  expect(select.value).toBe("price-desc");
  fireEvent.change(select, { target: { value: "price-asc" } });
  expect(new FormData(screen.getByRole<HTMLFormElement>("search")).get("order")).toBe("price-asc");
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?category=cups&order=price-desc#shop",
  );
});

it("offers default menu ordering and keeps it as the storefront default", () => {
  render(
    createElement(CatalogSearch, {
      search: "mug",
      order: "menu-order",
      orderingAvailable: true,
    }),
  );
  const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort products" });
  expect(select.value).toBe("menu-order");
  expect(screen.getByRole("option", { name: "Default sorting" })).toBeTruthy();
  fireEvent.change(select, { target: { value: "menu-order" } });
  expect(new FormData(screen.getByRole<HTMLFormElement>("search")).get("order")).toBe("menu-order");
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe("/#shop");
});

it("omits default menu ordering from pagination links while preserving the default", () => {
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "cups",
      order: "menu-order",
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&category=cups&page=2#shop",
  );
});

it("preserves price ordering across pagination links", () => {
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "cups",
      order: "price-desc",
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&category=cups&order=price-desc&page=2#shop",
  );
});

it("retains a tag in pagination and search controls while resetting the page on submit", () => {
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "cups",
      tag: "hand made",
      order: "title-desc",
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&category=cups&tag=hand%20made&order=title-desc&page=2#shop",
  );
  cleanup();
  render(
    createElement(CatalogSearch, {
      search: "mug",
      category: "cups",
      categories: [{ id: "cups", name: "Cups" }],
      tag: "hand made",
      tags: [{ id: "hand made", name: "Hand made" }],
      order: "title-desc",
      orderingAvailable: true,
    }),
  );
  const data = new FormData(screen.getByRole<HTMLFormElement>("search"));
  expect(data.get("tag")).toBe("hand made");
  expect(data.has("page")).toBe(false);
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?category=cups&tag=hand%20made&order=title-desc#shop",
  );
});

it("shows an unavailable selected tag without selecting all tags", () => {
  render(createElement(CatalogSearch, { search: "", tag: "unknown", tags: [] }));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Tag" }).value).toBe("unknown");
  expect(screen.getByRole("option", { name: "Unavailable tag" })).toBeTruthy();
});

it("preserves a supported tag when resetting an unsupported page request", () => {
  render(createElement(CatalogReset, { q: "mug", category: "cups", tag: "ceramic" }));
  expect(screen.getByRole("link", { name: "Reset browsing" }).getAttribute("href")).toBe(
    "/?q=mug&category=cups&tag=ceramic#shop",
  );
});

it("preserves price, availability and rating filters in search and pagination", () => {
  const filters = {
    currency: "USD",
    minPrice: "0.29",
    maxPrice: "12.50",
    availability: "purchasable",
    rating: "4",
  } as const;
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "cups",
      order: "menu-order",
      filters,
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&category=cups&currency=USD&minPrice=0.29&maxPrice=12.50&availability=purchasable&rating=4&page=2#shop",
  );
  cleanup();
  render(
    createElement(CatalogSearch, {
      search: "mug",
      category: "cups",
      filters,
      filtersAvailable: true,
    }),
  );
  const data = new FormData(screen.getByRole<HTMLFormElement>("search"));
  expect(data.get("currency")).toBe("USD");
  expect(data.get("minPrice")).toBe("0.29");
  expect(data.get("maxPrice")).toBe("12.50");
  expect(data.get("availability")).toBe("purchasable");
  expect(data.get("rating")).toBe("4");
  expect(data.has("page")).toBe(false);
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?category=cups&currency=USD&minPrice=0.29&maxPrice=12.50&availability=purchasable&rating=4#shop",
  );
});

it("renders multi-select stock status controls and preserves repeated values", () => {
  const availability = ["in-stock", "on-backorder"] as const;
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "",
      order: "menu-order",
      filters: { availability },
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&availability=in-stock&availability=on-backorder&page=2#shop",
  );
  cleanup();
  render(
    createElement(CatalogSearch, {
      search: "mug",
      filters: { availability },
      filtersAvailable: true,
      stockMultiSelectAvailable: true,
    }),
  );
  const form = screen.getByRole<HTMLFormElement>("search");
  const data = new FormData(form);
  expect(data.getAll("availability")).toEqual(["in-stock", "on-backorder"]);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "In stock" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Out of stock" }).checked).toBe(
    false,
  );
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?availability=in-stock&availability=on-backorder#shop",
  );
});

it("preserves multiple taxonomy selections in page links and search controls", () => {
  const selection = { categoryIds: ["cups", "plates"], tagIds: ["gift", "sale"] };
  render(
    createElement(CatalogPagination, {
      page: 1,
      pageCount: 2,
      q: "mug",
      category: "",
      order: "menu-order",
      ...selection,
    }),
  );
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
    "/?q=mug&categoryIds=cups&categoryIds=plates&tagIds=gift&tagIds=sale&page=2#shop",
  );
  cleanup();
  render(
    createElement(CatalogSearch, {
      search: "mug",
      multiSelectAvailable: true,
      categories: [
        { id: "cups", name: "Cups" },
        { id: "plates", name: "Plates" },
      ],
      tags: [
        { id: "gift", name: "Gift" },
        { id: "sale", name: "Sale" },
      ],
      ...selection,
    }),
  );
  const form = screen.getByRole<HTMLFormElement>("search");
  expect(new FormData(form).getAll("categoryIds")).toEqual(selection.categoryIds);
  expect(new FormData(form).getAll("tagIds")).toEqual(selection.tagIds);
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe(
    "/?categoryIds=cups&categoryIds=plates&tagIds=gift&tagIds=sale#shop",
  );
});

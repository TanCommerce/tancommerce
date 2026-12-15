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
      order: "title-asc",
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

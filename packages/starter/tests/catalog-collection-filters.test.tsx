// @vitest-environment jsdom
import { defaultParseSearch } from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CollectionFilters } from "../src/catalog-collection-filters.tsx";
import { collectionSearchParams, parseCollectionSearch } from "../src/catalog-collection-state.ts";
import { readCatalogView } from "../src/catalog-view.ts";

afterEach(cleanup);

it("edits one collection's facets without losing the other collection or unknown selections", async () => {
  const search = parseCollectionSearch(
    defaultParseSearch(
      "?recent.attributeTermIds=red&recent.attributeTermIds=missing&recent.category=cups&recent.availability=purchasable&recent.page=2&all.q=plate&all.page=3",
    ),
  );
  const readCatalogAttributeCounts = vi.fn(async () => [
    {
      id: "color",
      name: "Color",
      terms: [
        { id: "red", name: "Red", count: 2 },
        { id: "blue", name: "Blue", count: 1 },
      ],
    },
  ]);
  const api = {
    catalogAttributeVersion: 1 as const,
    catalogAttributeCountVersion: 1 as const,
    catalogTaxonomyVersion: 1 as const,
    catalogFilterVersion: 2 as const,
    readCatalog: async () => [],
    readCatalogAttributes: async () => [],
    readCatalogAttributeCounts,
    readCatalogCategories: async () => [{ id: "cups", name: "Cups" }],
    readCatalogTags: async () => [{ id: "sale", name: "Sale" }],
    browseCatalog: async () => ({ items: [], total: 0, page: 1, pageSize: 6, pageCount: 0 }),
  };
  const view = await readCatalogView(api, search.recent, 6, true);
  expect(readCatalogAttributeCounts).toHaveBeenCalledWith(
    expect.objectContaining({
      categoryId: "cups",
      attributeTermIds: ["red", "missing"],
      filters: { availability: "purchasable" },
    }),
  );
  const onSearch = vi.fn();
  const { container } = render(
    <CollectionFilters
      collection="recent"
      search={search.recent}
      otherParams={collectionSearchParams("all", search.all)}
      view={view}
      onSearch={onSearch}
    />,
  );
  const form = container.querySelector("form");
  if (!form) {
    throw new Error("Missing collection form");
  }
  const fields = within(form);
  expect(fields.getByLabelText<HTMLInputElement>("In stock").checked).toBe(true);
  expect(fields.getByLabelText<HTMLInputElement>("On backorder").checked).toBe(true);
  fireEvent.click(fields.getByLabelText("Red (2)"));
  fireEvent.click(fields.getByLabelText("Blue (1)"));
  fireEvent.click(fields.getByLabelText("In stock"));
  const params = new URLSearchParams();
  for (const [key, value] of new FormData(form)) {
    params.append(key, String(value));
  }
  const result = parseCollectionSearch(defaultParseSearch("?" + params.toString()));
  fireEvent.submit(form);
  const submitted = new URLSearchParams(onSearch.mock.calls[0][0]);
  expect(submitted.getAll("recent.attributeTermIds")).toEqual(["blue", "missing"]);
  expect(submitted.get("all.q")).toBe("plate");
  expect(result.recent.attributeTermIds).toEqual(["blue", "missing"]);
  expect(result.recent.categoryIds).toEqual(["cups"]);
  expect(result.recent.availability).toBe("on-backorder");
  expect(result.recent.page).toBeUndefined();
  expect(result.all).toEqual(search.all);
});

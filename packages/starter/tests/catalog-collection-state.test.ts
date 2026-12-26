import { defaultParseSearch } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { collectionSearchParams, parseCollectionSearch } from "../src/catalog-collection-state.ts";
import { readCatalogView } from "../src/catalog-view.ts";

it("keeps multiple collections independent across URL round trips", () => {
  const search = parseCollectionSearch(
    defaultParseSearch(
      "?recent.attributeTermIds=red&recent.attributeTermIds=blue&recent.page=2&all.categoryIds=cups&all.q=plate",
    ),
  );
  expect(search.recent).toMatchObject({ attributeTermIds: ["red", "blue"], page: 2 });
  expect(search.all).toMatchObject({ categoryIds: ["cups"], q: "plate" });
  const recent = collectionSearchParams("recent", { ...search.recent, page: 3 });
  const all = collectionSearchParams("all", search.all);
  const combined = new URLSearchParams([...recent, ...all]);
  const result = parseCollectionSearch(defaultParseSearch("?" + combined.toString()));
  expect(result.recent).toMatchObject({ attributeTermIds: ["red", "blue"], page: 3 });
  expect(result.all).toEqual(search.all);
  expect(parseCollectionSearch(result)).toEqual(result);
});

it("forwards attribute selections and rejects unsupported older catalog APIs", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    pageSize: 12,
    pageCount: 0,
  }));
  const search = { q: "", category: "", attributeTermIds: ["red", "blue"] };
  const old = await readCatalogView({ readCatalog: async () => [], browseCatalog }, search);
  expect(old.unavailable).toBe(true);
  expect(browseCatalog).not.toHaveBeenCalled();
  const current = await readCatalogView(
    {
      catalogAttributeVersion: 1,
      readCatalogAttributes: async () => [],
      readCatalog: async () => [],
      browseCatalog,
    },
    search,
  );
  expect(current.unavailable).toBe(false);
  expect(browseCatalog).toHaveBeenCalledWith(
    expect.objectContaining({ attributeTermIds: ["red", "blue"] }),
  );
});

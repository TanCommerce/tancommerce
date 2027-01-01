import { defaultParseSearch } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { collectionSearchParams, parseCollectionSearch } from "../src/catalog-collection-state.ts";
import { readCatalogView } from "../src/catalog-view.ts";
import { parseStoreSearch, stringifyStoreSearch } from "../src/store-search.ts";

it("preserves numeric text and repeated selections in collection navigation", () => {
  const query =
    "?recent.q=001&recent.minPrice=10&recent.currency=USD&recent.attributeTermIds=001&recent.attributeTermIds=002&all.q=002";
  const search = parseCollectionSearch(parseStoreSearch(query));
  expect(search.recent).toMatchObject({
    q: "001",
    minPrice: "10",
    attributeTermIds: ["001", "002"],
  });
  expect(search.all.q).toBe("002");
  const params = new URLSearchParams([
    ...collectionSearchParams("recent", search.recent),
    ...collectionSearchParams("all", search.all),
  ]);
  expect(parseCollectionSearch(parseStoreSearch(`?${params}`))).toEqual(search);
  expect(parseStoreSearch(stringifyStoreSearch(parseStoreSearch(query)))).toEqual(
    parseStoreSearch(query),
  );
});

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

it("keeps crafted attribute values inside their encoded collection parameter", () => {
  const crafted = "red&all.q=attacker#fragment?attributeTermIds=blue";
  const initial = parseCollectionSearch({});
  const recent = { ...initial.recent, attributeTermIds: [crafted] };
  const all = { ...initial.all, q: "ceramic plate" };
  const params = new URLSearchParams([
    ...collectionSearchParams("recent", recent),
    ...collectionSearchParams("all", all),
  ]);

  expect(params.getAll("recent.attributeTermIds")).toEqual([crafted]);
  expect(params.get("all.q")).toBe("ceramic plate");
  expect(params.has("recent.q")).toBe(false);
  expect(parseCollectionSearch(defaultParseSearch(`?${params.toString()}`))).toEqual({
    recent,
    all,
  });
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

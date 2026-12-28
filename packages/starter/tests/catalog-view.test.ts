import { parseCatalogSearch } from "../src/catalog-taxonomy-state.ts";
import { expect, it, vi } from "vite-plus/test";
import { catalogSearchSchema, readCatalogView, stockLabel } from "../src/catalog-view.ts";

const mug = {
  id: "mug",
  title: "Mug",
  description: "Stoneware",
  image: null,
  variants: [{ id: "v1", sku: "MUG", price: { currency: "USD", amount: 1000 }, inStock: true }],
};
const plate = {
  ...mug,
  id: "plate",
  title: "Plate",
  description: "",
  variants: [{ ...mug.variants[0], id: "v2", sku: "PLATE" }],
};
const categories = [{ id: "table", name: "Tableware", slug: "table", parentId: null }];

it("renders the configured public stock format without reconstructing hidden quantities", () => {
  expect(stockLabel({ inStock: true, stockDisplay: { quantity: 12, low: false } })).toBe(
    "12 in stock",
  );
  expect(stockLabel({ inStock: true, stockDisplay: { quantity: 2, low: true } })).toBe(
    "Only 2 left in stock",
  );
  expect(stockLabel({ inStock: true })).toBe("In stock");
  expect(stockLabel({ inStock: false })).toBe("Out of stock");
  expect(stockLabel({ inStock: true, onBackorder: true })).toBe("In stock");
  expect(stockLabel({ inStock: true, onBackorder: true }, { showBackorderStatus: true })).toBe(
    "On backorder",
  );
});

it("accepts numeric category IDs but rejects malformed category values", () => {
  expect(catalogSearchSchema.parse({ category: 123 })).toEqual({ q: "", category: "123", tag: "" });
  expect(catalogSearchSchema.safeParse({ category: ["table", "other"] }).success).toBe(false);
});

it("rejects malformed page and order parameters without expanding results", () => {
  for (const page of [0, -1, 1.5, "0", "1.5", "1e3", ["1", "2"]]) {
    expect(catalogSearchSchema.safeParse({ page }).success).toBe(false);
  }
  expect(catalogSearchSchema.parse({ page: "2", order: "title-desc" })).toMatchObject({
    page: 2,
    order: "title-desc",
  });
  expect(catalogSearchSchema.safeParse({ order: "unknown" }).success).toBe(false);
});

it("accepts and forwards the WooCommerce low-to-high price order", async () => {
  expect(catalogSearchSchema.parse({ order: "price-asc" })).toMatchObject({
    order: "price-asc",
  });
  expect(catalogSearchSchema.parse({ order: "menu-order" })).toMatchObject({
    order: "menu-order",
  });
  expect(catalogSearchSchema.parse({ order: "rating" })).toMatchObject({ order: "rating" });
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "", order: "price-asc" },
  );
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "price-asc",
    search: "",
  });
});

it("forwards newest sorting and reports an unsupported older core", async () => {
  expect(catalogSearchSchema.parse({ order: "date-desc" })).toMatchObject({ order: "date-desc" });
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "mug", category: "", order: "date-desc" },
  );
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "date-desc",
    search: "mug",
  });
  expect(view.products).toEqual([mug]);
  const oldCore = await readCatalogView(
    {
      readCatalog: async () => [mug],
      browseCatalog: async () => {
        throw new TypeError("Unsupported catalog ordering");
      },
    },
    { q: "", category: "", order: "date-desc" },
  );
  expect(oldCore).toMatchObject({ products: [], pagination: null, unavailable: true });
});

it("forwards rating sorting and fails closed when the installed core does not support it", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "", order: "rating" },
  );
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "rating",
    search: "",
  });
  expect(view.products).toEqual([mug]);

  const oldCore = await readCatalogView(
    {
      readCatalog: async () => [mug],
      browseCatalog: async () => {
        throw new TypeError("Unsupported catalog ordering");
      },
    },
    { q: "", category: "", order: "rating" },
  );
  expect(oldCore.products).toEqual([]);
  expect(oldCore.pagination).toBeNull();
  expect(oldCore.unavailable).toBe(true);
});

it("uses WooCommerce default menu ordering when no shopper order is selected", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "" },
  );
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "menu-order",
    search: "",
  });
  expect(view.unavailable).toBe(false);
});

it("keeps default browsing available when an older core only supports title ordering", async () => {
  const browseCatalog = vi.fn(async ({ order }: { order: string }) => {
    if (order === "menu-order") {
      throw new TypeError("Unsupported catalog ordering");
    }
    return { items: [mug], total: 1, page: 1, pageSize: 12, pageCount: 1 };
  });
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "" },
  );
  expect(browseCatalog.mock.calls.map(([options]) => options.order)).toEqual([
    "menu-order",
    "title-asc",
  ]);
  expect(view.products).toEqual([mug]);
  expect(view.unavailable).toBe(false);
});

it("fails closed when the shopper explicitly requests menu ordering from an older core", async () => {
  const browseCatalog = vi.fn(async () => {
    throw new TypeError("Unsupported catalog ordering");
  });
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "", order: "menu-order" },
  );
  expect(view.products).toEqual([]);
  expect(view.pagination).toBeNull();
  expect(view.unavailable).toBe(true);
});

it("shows an unavailable outcome instead of comparing mixed-currency prices", async () => {
  const readCatalog = vi.fn(async () => [mug, plate]);
  const browseCatalog = vi.fn(async () => {
    throw Object.assign(new TypeError("Catalog price ordering requires a single currency"), {
      code: "CATALOG_PRICE_ORDERING_UNSUPPORTED",
    });
  });
  const view = await readCatalogView(
    { readCatalog, browseCatalog },
    { q: "", category: "", order: "price-asc" },
  );
  expect(view).toMatchObject({
    catalog: [mug, plate],
    products: [],
    pagination: null,
    unavailable: true,
  });
  expect(readCatalog).toHaveBeenCalledWith();
});

it("keeps price ordering unavailable with older cores that reject unknown order values", async () => {
  const readCatalog = vi.fn(async () => [mug, plate]);
  const browseCatalog = vi.fn(async () => {
    throw new TypeError("Unsupported catalog ordering");
  });
  const view = await readCatalogView(
    { readCatalog, browseCatalog },
    { q: "", category: "", order: "price-desc" },
  );
  expect(view.products).toEqual([]);
  expect(view.unavailable).toBe(true);
  expect(readCatalog).toHaveBeenCalledWith();
});

it("propagates unrelated catalog browse failures", async () => {
  const readCatalog = vi.fn(async () => [mug, plate]);
  const browseCatalog = vi.fn(async () => {
    throw new Error("Catalog storage is unavailable");
  });
  await expect(
    readCatalogView({ readCatalog, browseCatalog }, { q: "", category: "", order: "price-asc" }),
  ).rejects.toThrow("Catalog storage is unavailable");
  expect(readCatalog).not.toHaveBeenCalled();
});

it("passes the selected search, category, order and page to the public browsing API", async () => {
  const readCatalog = vi.fn(async () => [mug, plate]);
  const browseCatalog = vi.fn(async () => ({
    items: [plate],
    total: 25,
    page: 2,
    pageSize: 12,
    pageCount: 3,
  }));
  const view = await readCatalogView(
    { readCatalog, readCatalogCategories: async () => categories, browseCatalog },
    { q: "clay", category: "table", page: 2, order: "title-desc" },
  );
  expect(browseCatalog).toHaveBeenCalledWith({
    search: "clay",
    categoryId: "table",
    page: 2,
    pageSize: 12,
    order: "title-desc",
  });
  expect(view.products).toEqual([plate]);
  expect(view.catalog).toEqual([plate]);
  expect(readCatalog).not.toHaveBeenCalled();
  expect(view.pagination).toMatchObject({ page: 2, pageCount: 3, total: 25 });
});

it("keeps legacy catalogs usable but fails closed for unsupported page or ordering requests", async () => {
  const api = { readCatalog: async () => [mug, plate] };
  const normal = await readCatalogView(api, { q: "", category: "" });
  expect(normal.products).toEqual([mug, plate]);
  expect(normal.pagination).toBeNull();
  const next = await readCatalogView(api, { q: "", category: "", page: 2, order: "title-asc" });
  expect(next.products).toEqual([]);
  expect(next.unavailable).toBe(true);
  const descending = await readCatalogView(api, {
    q: "",
    category: "",
    page: 1,
    order: "title-desc",
  });
  expect(descending.products).toEqual([]);
  expect(descending.unavailable).toBe(true);
  const priceOrder = await readCatalogView(api, { q: "", category: "", order: "price-asc" });
  expect(priceOrder.products).toEqual([]);
  expect(priceOrder.unavailable).toBe(true);
  const explicitDefault = await readCatalogView(api, { q: "", category: "", page: 1 });
  expect(explicitDefault.products).toEqual([]);
  expect(explicitDefault.unavailable).toBe(true);
});

it("filters a published category and search together while retaining the full catalog for the cart", async () => {
  const readCatalog = vi.fn(async (options?: { categoryId?: string }) =>
    options?.categoryId ? [mug] : [mug, plate],
  );
  const view = await readCatalogView(
    { readCatalog, readCatalogCategories: async () => categories },
    { q: "stone", category: "table" },
  );
  expect(view.categories).toEqual(categories);
  expect(view.products.map((product) => product.id)).toEqual(["mug"]);
  expect(view.catalog.map((product) => product.id)).toEqual(["mug", "plate"]);
  expect(readCatalog).toHaveBeenCalledWith({ categoryId: "table" });
});

it("fails closed for an unavailable category and never asks the provider to expand it", async () => {
  const readCatalog = vi.fn(async () => [mug]);
  const view = await readCatalogView(
    { readCatalog, readCatalogCategories: async () => categories },
    { q: "", category: "hidden" },
  );
  expect(view.products).toEqual([]);
  expect(readCatalog).toHaveBeenCalledTimes(1);
});

it("supports an older catalog package without categories, but never expands a requested category", async () => {
  const readCatalog = vi.fn(async () => [mug, plate]);
  const unfiltered = await readCatalogView({ readCatalog }, { q: "plate", category: "" });
  expect(unfiltered.products.map((product) => product.id)).toEqual(["plate"]);
  const filtered = await readCatalogView({ readCatalog }, { q: "", category: "table" });
  expect(filtered.categories).toEqual([]);
  expect(filtered.products).toEqual([]);
});

it("passes an enabled tag with search, category, order and page to the browsing API", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    {
      readCatalog: async () => [mug, plate],
      readCatalogCategories: async () => categories,
      readCatalogTags: async () => [{ id: "ceramic", name: "Ceramic" }],
      browseCatalog,
    },
    { q: "mug", category: "table", tag: "ceramic", page: 1, order: "title-desc" },
  );
  expect(view.tags).toEqual([{ id: "ceramic", name: "Ceramic" }]);
  expect(view.products).toEqual([mug]);
  expect(view.catalog).toEqual([mug]);
  expect(browseCatalog).toHaveBeenCalledWith({
    search: "mug",
    categoryId: "table",
    tagId: "ceramic",
    page: 1,
    pageSize: 12,
    order: "title-desc",
  });
});

it("does not silently ignore a tag with an older core that has paging but no tag API", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const api = { readCatalog: async () => [mug], browseCatalog };
  const normal = await readCatalogView(api, { q: "", category: "" });
  expect(normal.products).toEqual([mug]);
  const filtered = await readCatalogView(api, { q: "", category: "", tag: "ceramic" });
  expect(filtered.products).toEqual([]);
  expect(filtered.unavailable).toBe(true);
  expect(browseCatalog).toHaveBeenCalledTimes(1);
});

it("rejects a malformed tag search parameter", () => {
  expect(catalogSearchSchema.safeParse({ tag: ["one", "two"] }).success).toBe(false);
  expect(catalogSearchSchema.parse({ tag: 123 })).toMatchObject({ tag: "123" });
});

it("uses a supported tag without paging and rejects unknown tags without expanding results", async () => {
  const readCatalog = vi.fn(async (options?: { tagId?: string }) =>
    options?.tagId ? [mug] : [mug, plate],
  );
  const api = { readCatalog, readCatalogTags: async () => [{ id: "ceramic", name: "Ceramic" }] };
  const supported = await readCatalogView(api, { q: "mug", category: "", tag: "ceramic" });
  expect(supported.products).toEqual([mug]);
  expect(readCatalog).toHaveBeenCalledWith({ tagId: "ceramic" });
  const calls = readCatalog.mock.calls.length;
  const unknown = await readCatalogView(api, { q: "", category: "", tag: "hidden" });
  expect(unknown.products).toEqual([]);
  expect(readCatalog.mock.calls.length).toBe(calls + 1);
});

it("validates price ranges and sends precise minor units to the catalog", async () => {
  for (const query of [
    { minPrice: "1.00" },
    { currency: "USD", minPrice: "2.00", maxPrice: "1.00" },
    { currency: "USD", minPrice: "1.001" },
    { currency: "USD", maxPrice: "1e4" },
    { currency: "XXX", minPrice: "1" },
    { rating: "6" },
    { availability: "unknown" },
  ]) {
    expect(catalogSearchSchema.safeParse(query).success).toBe(false);
  }
  const query = catalogSearchSchema.parse({
    currency: "USD",
    minPrice: "0.29",
    maxPrice: "12.50",
    availability: "purchasable",
    rating: "4",
  });
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog, catalogFilterVersion: 1 },
    query,
  );
  expect(view.filtersAvailable).toBe(true);
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "menu-order",
    search: "",
    filters: {
      price: { currency: "USD", minAmount: 29, maxAmount: 1250 },
      availability: "purchasable",
      minRating: 4,
    },
  });
});

it("accepts and forwards multiple stock status selections only to the current filter contract", async () => {
  const query = catalogSearchSchema.parse({
    availability: ["on-backorder", "out-of-stock", "on-backorder"],
  });
  expect(query.availability).toEqual(["on-backorder", "out-of-stock"]);
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const current = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog, catalogFilterVersion: 2 },
    { q: "", category: "", availability: query.availability },
  );
  expect(current).toMatchObject({ filtersAvailable: true, stockMultiSelectAvailable: true });
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "menu-order",
    search: "",
    filters: { availability: ["on-backorder", "out-of-stock"] },
  });

  const older = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog, catalogFilterVersion: 1 },
    { q: "", category: "", availability: query.availability },
  );
  expect(older).toMatchObject({ unavailable: true, stockMultiSelectAvailable: false });
  expect(browseCatalog).toHaveBeenCalledTimes(1);
});

it("does not silently ignore requested filters with an older core", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "", rating: "4" },
  );
  expect(view).toMatchObject({
    products: [],
    pagination: null,
    unavailable: true,
    filtersAvailable: false,
  });
  expect(browseCatalog).not.toHaveBeenCalled();
});

it("accepts repeated taxonomy selections and forwards them to the current core", async () => {
  expect(catalogSearchSchema.parse({ categoryIds: [123, "cups"], tagIds: "gift" })).toMatchObject({
    categoryIds: ["123", "cups"],
    tagIds: ["gift"],
  });
  expect(catalogSearchSchema.safeParse({ categoryIds: [""] }).success).toBe(false);
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const selection = { categoryIds: ["cups", "plates"], tagIds: ["gift", "sale"] };
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog, catalogTaxonomyVersion: 1 },
    { q: "", category: "", ...selection },
  );
  expect(view.multiSelectAvailable).toBe(true);
  expect(browseCatalog).toHaveBeenCalledWith({
    page: 1,
    pageSize: 12,
    order: "menu-order",
    search: "",
    ...selection,
  });
});

it("rejects multi-selection requests for older cores without broadening the result", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const view = await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog },
    { q: "", category: "", categoryIds: ["cups", "plates"] },
  );
  expect(view).toMatchObject({
    products: [],
    pagination: null,
    unavailable: true,
    multiSelectAvailable: false,
  });
  expect(browseCatalog).not.toHaveBeenCalled();
});

it("preserves taxonomy IDs that resemble JSON values in URLs", () => {
  const parsed = parseCatalogSearch(
    "?categoryIds=12345678901234567890&categoryIds=true&tagIds=null",
  );
  expect(catalogSearchSchema.parse(parsed)).toMatchObject({
    categoryIds: ["12345678901234567890", "true"],
    tagIds: ["null"],
  });
});

it("uses relevance for default searches only when the installed catalog supports it", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    pageSize: 12,
    pageCount: 0,
  }));
  const readCatalog = vi.fn(async () => []);
  const api = { readCatalog, browseCatalog, catalogRelevanceVersion: 1 };
  await readCatalogView(api, { q: "blue mug", category: "" });
  expect(browseCatalog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      order: "relevance",
      search: "blue mug",
    }),
  );
  await readCatalogView(api, { q: "blue mug", category: "", order: "menu-order" });
  expect(browseCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ order: "menu-order" }));
  await readCatalogView({ readCatalog, browseCatalog }, { q: "blue mug", category: "" });
  expect(browseCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ order: "menu-order" }));
  expect(catalogSearchSchema.parse({ order: "" }).order).toBeUndefined();
});

it("requests facet counts with the collection filters when the core supports them", async () => {
  const attributes = [{ id: "color", name: "Color", terms: [{ id: "red", name: "Red" }] }];
  const readCatalogAttributeCounts = vi.fn(async () => [
    { ...attributes[0], terms: [{ id: "red", name: "Red", count: 2 }] },
  ]);
  const api = {
    catalogAttributeVersion: 1,
    catalogAttributeCountVersion: 1,
    readCatalogAttributes: async () => attributes,
    readCatalogAttributeCounts,
    readCatalog: async () => [mug],
    browseCatalog: async () => ({ items: [mug], total: 1, page: 1, pageSize: 6, pageCount: 1 }),
  };
  const search = { q: "mug", category: "table", attributeTermIds: ["red"], rating: "4" } as const;
  const view = await readCatalogView(api, search, 6, true);
  expect(readCatalogAttributeCounts).toHaveBeenCalledWith({
    search: "mug",
    categoryId: "table",
    attributeTermIds: ["red"],
    filters: { minRating: 4 },
  });
  expect(view.attributes[0]?.terms[0]?.count).toBe(2);
  const ordinary = await readCatalogView(api, search, 6);
  expect(ordinary.attributes).toEqual(attributes);
  expect(readCatalogAttributeCounts).toHaveBeenCalledTimes(1);
  const older = await readCatalogView(
    { ...api, catalogAttributeCountVersion: undefined },
    search,
    6,
    true,
  );
  expect(older.attributes).toEqual(attributes);
});

it("passes JPY price filters to the catalog as whole yen", async () => {
  const browseCatalog = vi.fn(async () => ({
    items: [mug],
    total: 1,
    page: 1,
    pageSize: 12,
    pageCount: 1,
  }));
  const query = catalogSearchSchema.parse({ currency: "JPY", minPrice: "1200", maxPrice: "1400" });
  await readCatalogView(
    { readCatalog: async () => [mug], browseCatalog, catalogFilterVersion: 1 },
    query,
  );
  expect(browseCatalog).toHaveBeenCalledWith(
    expect.objectContaining({
      filters: { price: { currency: "JPY", minAmount: 1200, maxAmount: 1400 } },
    }),
  );
  expect(catalogSearchSchema.safeParse({ currency: "JPY", minPrice: "12.00" }).success).toBe(false);
});

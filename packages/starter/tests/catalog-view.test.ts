import { expect, it, vi } from "vite-plus/test";
import { catalogSearchSchema, readCatalogView } from "../src/catalog-view.ts";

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

it("accepts numeric category IDs but rejects malformed category values", () => {
  expect(catalogSearchSchema.parse({ category: 123 })).toEqual({ q: "", category: "123" });
  expect(catalogSearchSchema.safeParse({ category: ["table", "other"] }).success).toBe(false);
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

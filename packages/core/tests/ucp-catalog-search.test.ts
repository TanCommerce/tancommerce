import { expect, it } from "vite-plus/test";
import { searchUcpCatalog } from "../src/ucp-catalog-search.ts";

const entries = ["a", "b", "c"].map((id, index) => ({
  product: {
    id,
    title: "Shirt " + id,
    description: "Cotton",
    image: null,
    variants: [
      {
        id: "v" + id,
        sku: id,
        price: { currency: "USD", amount: 100 + index * 100 },
        inStock: true,
      },
    ],
  },
  categories: index === 2 ? ["Sale"] : ["Clothing"],
}));

it("filters authorized products and returns stable cursor pages", () => {
  const first = searchUcpCatalog(entries, { query: "shirt", pagination: { limit: 1 } });
  expect(first.status).toBe("ok");
  if (first.status !== "ok") {
    throw new Error("Expected results");
  }
  expect(first.products.map((product) => product.id)).toEqual(["a"]);
  expect(first.pagination.has_next_page).toBe(true);
  const cursor = first.pagination.cursor;
  const next = searchUcpCatalog([...entries].reverse(), {
    query: "shirt",
    pagination: { limit: 1, cursor },
  });
  expect(next).toMatchObject({
    status: "ok",
    products: [{ id: "b" }],
    pagination: { total_count: 3 },
  });
  expect(searchUcpCatalog(entries, { query: "cotton", pagination: { cursor } })).toEqual({
    status: "invalid_cursor",
  });
  expect(
    searchUcpCatalog(entries, {
      filters: { categories: ["Clothing"], price: { min: 150, max: 250 } },
      context: { currency: "USD" },
    }),
  ).toMatchObject({
    status: "ok",
    products: [{ id: "b", categories: [{ value: "Clothing", taxonomy: "merchant" }] }],
  });
});

it("rejects invalid requests, cursors and currency conversions", () => {
  expect(searchUcpCatalog(entries, {})).toEqual({ status: "invalid_request" });
  expect(searchUcpCatalog(entries, { filters: { price: { min: 100 } } })).toEqual({
    status: "invalid_request",
  });
  expect(searchUcpCatalog(entries, { query: "shirt", pagination: { cursor: "%" } })).toEqual({
    status: "invalid_cursor",
  });
  expect(
    searchUcpCatalog(entries, {
      filters: { price: { min: 200, max: 100 } },
      context: { currency: "USD" },
    }),
  ).toEqual({ status: "invalid_request" });
  expect(
    searchUcpCatalog(entries, { filters: { price: { min: 100 } }, context: { currency: "NGN" } }),
  ).toEqual({ status: "unsupported_currency" });
  expect(searchUcpCatalog([...entries, entries[0]], { query: "shirt" })).toEqual({
    status: "unsupported_catalog",
  });
});

it("requires variant titles even when a price filter selects a single variant", () => {
  const item = {
    ...entries[0],
    product: {
      ...entries[0].product,
      variants: [
        entries[0].product.variants[0],
        { id: "other", sku: "other", price: { currency: "USD", amount: 999 }, inStock: true },
      ],
    },
  };
  expect(
    searchUcpCatalog([item], { filters: { price: { max: 200 } }, context: { currency: "USD" } }),
  ).toEqual({ status: "unsupported_catalog" });
});

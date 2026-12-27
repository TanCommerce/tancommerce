import { expect, it } from "vite-plus/test";
import { lookupUcpCatalog } from "../src/ucp-catalog-lookup.ts";

const entries = [
  {
    product: {
      id: "p",
      title: "Shirt",
      description: "Cotton",
      image: null,
      variants: [
        { id: "blue", sku: "B", price: { currency: "USD", amount: 100 }, inStock: true },
        { id: "red", sku: "R", price: { currency: "USD", amount: 200 }, inStock: false },
      ],
    },
    categories: ["Clothing"],
    variantTitles: { blue: "Blue", red: "Red" },
  },
];

it("correlates product and variant IDs and deduplicates inputs", () => {
  const result = lookupUcpCatalog(entries, { ids: ["p", "blue", "blue", "red", "missing"] });
  expect(result).toMatchObject({
    status: "ok",
    products: [
      {
        id: "p",
        variants: [
          {
            id: "blue",
            inputs: [
              { id: "p", match: "featured" },
              { id: "blue", match: "exact" },
            ],
          },
          { id: "red", inputs: [{ id: "red", match: "exact" }] },
        ],
      },
    ],
  });
});

it("filters after resolution and rejects invalid or ambiguous requests", () => {
  expect(
    lookupUcpCatalog(entries, {
      ids: ["p", "blue"],
      filters: { price: { min: 150 } },
      context: { currency: "USD" },
    }),
  ).toMatchObject({
    status: "ok",
    products: [{ variants: [{ id: "red", inputs: [{ id: "p", match: "featured" }] }] }],
  });
  expect(lookupUcpCatalog(entries, { ids: [] })).toEqual({ status: "invalid_request" });
  expect(lookupUcpCatalog(entries, { ids: ["p"], filters: { price: { min: 1 } } })).toEqual({
    status: "invalid_request",
  });
  expect(
    lookupUcpCatalog(entries, {
      ids: ["p"],
      filters: { price: { min: 1 } },
      context: { currency: "NGN" },
    }),
  ).toEqual({ status: "unsupported_currency" });
  expect(lookupUcpCatalog([...entries, ...entries], { ids: ["p"] })).toEqual({
    status: "unsupported_catalog",
  });
  expect(lookupUcpCatalog(entries, { ids: ["p"], filters: { categories: ["Other"] } })).toEqual({
    status: "ok",
    products: [],
  });
});

it("supports a simple product whose variant shares its ID", () => {
  const source = entries[0];
  const simple = {
    ...source,
    product: {
      ...source.product,
      variants: [{ id: "p", sku: "P", price: { currency: "USD", amount: 100 }, inStock: true }],
    },
  };
  expect(lookupUcpCatalog([simple], { ids: ["p"] })).toMatchObject({
    status: "ok",
    products: [{ id: "p", variants: [{ id: "p", inputs: [{ id: "p", match: "exact" }] }] }],
  });
});

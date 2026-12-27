import { expect, it } from "vite-plus/test";
import { getUcpProductDetail } from "../src/ucp-product-detail.ts";

const entry = {
  product: {
    id: "shirt",
    title: "Shirt",
    description: "Cotton",
    image: null,
    variants: [
      { id: "red-s", sku: "RS", price: { currency: "USD", amount: 100 }, inStock: true },
      { id: "red-l", sku: "RL", price: { currency: "USD", amount: 120 }, inStock: false },
      { id: "blue-l", sku: "BL", price: { currency: "USD", amount: 130 }, inStock: true },
    ],
  },
  categories: ["Clothing"],
  variantTitles: { "red-s": "Red / Small", "red-l": "Red / Large", "blue-l": "Blue / Large" },
  variantOptions: {
    "red-s": [
      { name: "Color", label: "Red" },
      { name: "Size", label: "Small" },
    ],
    "red-l": [
      { name: "Color", label: "Red" },
      { name: "Size", label: "Large" },
    ],
    "blue-l": [
      { name: "Color", label: "Blue" },
      { name: "Size", label: "Large" },
    ],
  },
};

it("narrows by selections and reports availability for alternative values", () => {
  const result = getUcpProductDetail([entry], {
    id: "shirt",
    selected: [{ name: "Size", label: "Small" }],
  });
  expect(result).toMatchObject({
    status: "ok",
    featuredId: "red-s",
    product: {
      selected: [{ name: "Size", label: "Small" }],
      variants: [{ id: "red-s" }],
      options: [
        {
          name: "Color",
          values: [
            { label: "Red", exists: true, available: true },
            { label: "Blue", exists: false, available: false },
          ],
        },
        {
          name: "Size",
          values: [
            { label: "Small", exists: true, available: true },
            { label: "Large", exists: true, available: true },
          ],
        },
      ],
    },
  });
});

it("relaxes lower priority options and honors a requested variant over conflicting choices", () => {
  expect(
    getUcpProductDetail([entry], {
      id: "shirt",
      selected: [
        { name: "Color", label: "Blue" },
        { name: "Size", label: "Small" },
      ],
      preferences: ["Color", "Size"],
    }),
  ).toMatchObject({
    status: "ok",
    featuredId: "blue-l",
    product: { selected: [{ name: "Color", label: "Blue" }], variants: [{ id: "blue-l" }] },
  });
  expect(
    getUcpProductDetail([entry], {
      id: "red-l",
      selected: [{ name: "Color", label: "Blue" }],
    }),
  ).toMatchObject({
    status: "ok",
    featuredId: "red-l",
    product: {
      selected: [
        { name: "Color", label: "Red" },
        { name: "Size", label: "Large" },
      ],
    },
  });
});

it("rejects ambiguous catalogs, invalid requests, and filtered or unauthorized IDs", () => {
  expect(getUcpProductDetail([], { id: "shirt" })).toEqual({ status: "not_found" });
  expect(getUcpProductDetail([entry, entry], { id: "shirt" })).toEqual({
    status: "unsupported_catalog",
  });
  expect(getUcpProductDetail([{ ...entry, variantOptions: {} }], { id: "shirt" })).toEqual({
    status: "unsupported_catalog",
  });
  expect(
    getUcpProductDetail([entry], {
      id: "shirt",
      selected: [
        { name: "Color", label: "Red" },
        { name: "Color", label: "Blue" },
      ],
    }),
  ).toEqual({ status: "invalid_request" });
  expect(getUcpProductDetail([entry], { id: "shirt", filters: { price: { min: 200 } } })).toEqual({
    status: "invalid_request",
  });
  expect(
    getUcpProductDetail([entry], {
      id: "shirt",
      filters: { price: { min: 200 } },
      context: { currency: "USD" },
    }),
  ).toEqual({ status: "not_found" });
  expect(
    getUcpProductDetail([entry], {
      id: "shirt",
      filters: { price: { min: 1 } },
      context: { currency: "NGN" },
    }),
  ).toEqual({ status: "unsupported_currency" });
});

it("distinguishes an unavailable combination from a missing one", () => {
  const result = getUcpProductDetail([entry], {
    id: "shirt",
    selected: [{ name: "Color", label: "Red" }],
  });
  expect(result).toMatchObject({
    status: "ok",
    product: {
      options: [
        { name: "Color" },
        {
          name: "Size",
          values: [
            { label: "Small", exists: true, available: true },
            { label: "Large", exists: true, available: false },
          ],
        },
      ],
    },
  });
});

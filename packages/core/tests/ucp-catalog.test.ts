import { expect, it } from "vite-plus/test";
import type { CatalogProduct } from "../src/catalog.ts";
import { projectUcpCatalogProduct } from "../src/ucp-catalog.ts";

const product: CatalogProduct = {
  id: "p1",
  title: "Shirt",
  description: "Cotton",
  image: null,
  variants: [
    { id: "v1", sku: "BLUE", price: { currency: "USD", amount: 1200 }, inStock: true },
    { id: "v2", sku: "RED", price: { currency: "USD", amount: 1500 }, inStock: false },
  ],
};

it("projects authorized variant prices and availability without exposing other fields", () => {
  const result = projectUcpCatalogProduct(product, { v1: "Blue", v2: "Red" });
  expect(result).toEqual({
    status: "projected",
    product: {
      id: "p1",
      title: "Shirt",
      description: { plain: "Cotton" },
      price_range: {
        min: { currency: "USD", amount: 1200 },
        max: { currency: "USD", amount: 1500 },
      },
      variants: [
        {
          id: "v1",
          title: "Blue",
          description: { plain: "Cotton" },
          sku: "BLUE",
          price: { currency: "USD", amount: 1200 },
          availability: { available: true },
        },
        {
          id: "v2",
          title: "Red",
          description: { plain: "Cotton" },
          sku: "RED",
          price: { currency: "USD", amount: 1500 },
          availability: { available: false },
        },
      ],
    },
  });
});

it("rejects missing labels, mixed currencies, invalid prices and duplicate IDs", () => {
  expect(projectUcpCatalogProduct(product).status).toBe("unsupported");
  const [first, second] = product.variants;
  if (!first || !second) {
    throw new Error("Missing test variants");
  }
  for (const variant of [
    { ...second, id: first.id },
    { ...second, price: { currency: "NGN", amount: 1500 } },
    { ...second, price: { currency: "USD", amount: -1 } },
  ]) {
    expect(
      projectUcpCatalogProduct(
        { ...product, variants: [first, variant] },
        { v1: "Blue", v2: "Red" },
      ),
    ).toEqual({ status: "unsupported", reason: "invalid_variants" });
  }
  expect(projectUcpCatalogProduct({ ...product, variants: [] }).status).toBe("unsupported");
  expect(projectUcpCatalogProduct({ ...product, external: { url: null, label: "Visit" } })).toEqual(
    { status: "unsupported", reason: "product_type" },
  );
});

it("uses the product title for a single variant", () => {
  const result = projectUcpCatalogProduct({ ...product, variants: product.variants.slice(0, 1) });
  expect(result).toMatchObject({
    status: "projected",
    product: { variants: [{ title: "Shirt" }] },
  });
});

it("does not copy extra price fields or use inherited variant titles", () => {
  const price = { currency: "USD", amount: 1200, internal: "private" };
  const item = { ...product, variants: [{ id: "__proto__", sku: "", price, inStock: true }] };
  const result = projectUcpCatalogProduct(item);
  expect(result.status).toBe("projected");
  expect(JSON.stringify(result)).not.toContain("private");
  expect(JSON.stringify(result)).not.toContain("internal");
});

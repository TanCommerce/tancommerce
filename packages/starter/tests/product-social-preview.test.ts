import type { CatalogProduct } from "tancommerce/catalog";
import { expect, it } from "vite-plus/test";
import { productSocialPreview } from "../src/product-social-preview.ts";

const product: CatalogProduct = {
  id: "cup / 1",
  title: "Stoneware cup",
  description: "<p>Handmade</p>  cup",
  image: "/media/cup.jpg",
  variants: [{ id: "v1", sku: "CUP", price: { currency: "USD", amount: 1200 }, inStock: true }],
  ratingSummary: { averageRating: 4.5, count: 2 },
};

function properties(tags: ReturnType<typeof productSocialPreview>) {
  return Object.fromEntries(
    tags.map((tag) => ["property" in tag ? tag.property : tag.name, tag.content]),
  );
}

it("uses the configured public origin and published product data for previews", () => {
  expect(
    properties(
      productSocialPreview(
        product,
        "http://internal/serverFn?token=secret",
        "https://shop.example",
      ),
    ),
  ).toEqual({
    "og:type": "product",
    "og:title": "Stoneware cup",
    "og:url": "https://shop.example/products/cup%20%2F%201",
    "og:description": "Handmade cup",
    "og:image": "https://shop.example/media/cup.jpg",
    "og:image:alt": "Stoneware cup",
    "twitter:card": "summary_large_image",
    "og:availability": "instock",
    "og:rating": "4.5",
    "og:rating_scale": "5",
    "og:rating_count": "2",
  });
});

it("omits unsafe image URLs, empty descriptions and disabled ratings", () => {
  const tags = properties(
    productSocialPreview(
      {
        ...product,
        image: "javascript:alert(1)",
        description: "<p> </p>",
        reviewsEnabled: false,
      },
      "https://shop.example/serverFn",
    ),
  );
  expect(tags["twitter:card"]).toBe("summary");
  expect(tags).not.toHaveProperty("og:image");
  expect(tags).not.toHaveProperty("og:description");
  expect(tags).not.toHaveProperty("og:rating");
});

it("reports backorders and unavailable products without inventing grouped availability", () => {
  const variant = product.variants[0];
  if (!variant) {
    throw new Error("Missing test variant");
  }
  const preview = (variants: CatalogProduct["variants"]) =>
    properties(productSocialPreview({ ...product, variants }, "https://shop.example"));
  expect(preview([{ ...variant, onBackorder: true }])["og:availability"]).toBe("backorder");
  expect(preview([{ ...variant, inStock: false }])["og:availability"]).toBe("out of stock");
  expect(
    properties(productSocialPreview({ ...product, groupedChildren: [] }, "https://shop.example")),
  ).not.toHaveProperty("og:availability");
});

it("rejects non-web origins and credential-bearing images", () => {
  const invalid = properties(
    productSocialPreview(product, "https://shop.example", "file:///private"),
  );
  expect(invalid).not.toHaveProperty("og:url");
  expect(invalid).not.toHaveProperty("og:image");
  const credentials = properties(
    productSocialPreview(
      { ...product, image: "https://user:pass@cdn.example/image.jpg" },
      "https://shop.example",
    ),
  );
  expect(credentials).not.toHaveProperty("og:image");
});

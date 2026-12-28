import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { ProductGalleryMeta } from "../src/product-gallery-meta.tsx";
import type { CatalogProduct } from "tancommerce/catalog";
import { expect, it } from "vite-plus/test";
import { productSocialPreview } from "../src/product-social-preview.ts";

const product: CatalogProduct = {
  id: "cup / 1",
  productType: "simple",
  title: "Stoneware cup",
  description: "<p>Handmade</p>  cup",
  image: "/media/cup.jpg",
  variants: [{ id: "v1", sku: "CUP", price: { currency: "USD", amount: 1200 }, inStock: true }],
  ratingSummary: { averageRating: 4.5, count: 2 },
};

it("emits safe standard price metadata for a single simple product variant", () => {
  expect(
    properties(productSocialPreview(product, "https://shop.example", undefined, true)),
  ).toMatchObject({
    "product:price:amount": "12.00",
    "product:price:currency": "USD",
    "og:price:amount": "12.00",
    "og:price:currency": "USD",
  });
});

it("emits sale and standard prices from the tax-presented variant", () => {
  const saleProduct: CatalogProduct = {
    ...product,
    variants: [
      {
        id: "v1",
        sku: "CUP",
        price: { currency: "USD", amount: 900 },
        regularPrice: { currency: "USD", amount: 1200 },
        onSale: true,
        saleDates: { start: "2026-12-17T05:00:00+00:00", end: "2026-12-18T04:59:59+00:00" },
        inStock: true,
      },
    ],
  };
  expect(
    properties(productSocialPreview(saleProduct, "https://shop.example", undefined, true)),
  ).toMatchObject({
    "product:price:amount": "9.00",
    "product:price:currency": "USD",
    "product:sale_price:amount": "9.00",
    "product:sale_price:currency": "USD",
    "og:price:amount": "12.00",
    "og:price:standard_amount": "12.00",
    "product:sale_price_dates:start": "2026-12-17T05:00:00+00:00",
    "product:sale_price_dates:end": "2026-12-18T04:59:59+00:00",
    "og:price:start_date": "2026-12-17T05:00:00+00:00",
    "og:price:end_date": "2026-12-18T04:59:59+00:00",
    "og:price:currency": "USD",
  });
});

it("omits price metadata for ambiguous or unavailable displayed prices", () => {
  const productWithTwoVariants = {
    ...product,
    variants: [...product.variants, { ...product.variants[0], id: "v2" }],
  };
  for (const candidate of [
    productWithTwoVariants,
    { ...product, productType: "variable" as const },
    { ...product, productType: "grouped" as const },
    { ...product, productType: "external" as const },
    { ...product, productType: undefined },
  ]) {
    expect(
      properties(productSocialPreview(candidate, "https://shop.example", undefined, true)),
    ).not.toHaveProperty("product:price:amount");
  }
  expect(
    properties(productSocialPreview(product, "https://shop.example", undefined, false)),
  ).not.toHaveProperty("product:price:amount");
});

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

it("limits gallery previews to six unique safe image URLs in order", () => {
  const tags = productSocialPreview(
    {
      ...product,
      galleryImages: [
        "/media/cup.jpg",
        "javascript:alert(1)",
        "https://user:pass@cdn.example/x",
        ...Array.from({ length: 8 }, (_, index) => `/media/${index}.jpg`),
      ],
    },
    "https://shop.example",
  );
  const images = tags.flatMap((tag) =>
    "property" in tag && tag.property === "og:image" ? [tag.content] : [],
  );
  expect(images).toEqual([
    "https://shop.example/media/cup.jpg",
    ...Array.from({ length: 5 }, (_, index) => `https://shop.example/media/${index}.jpg`),
  ]);
});

it("renders repeated gallery properties into the server-rendered head", () => {
  const tags = productSocialPreview(
    { ...product, galleryImages: ["/second.jpg"] },
    "https://shop.example",
  );
  const html = renderToStaticMarkup(createElement(ProductGalleryMeta, { tags }));
  expect(html).toContain('property="og:image" content="https://shop.example/media/cup.jpg"');
  expect(html).toContain('property="og:image" content="https://shop.example/second.jpg"');
  expect(html.match(/property="og:image"/g)).toHaveLength(2);
});

it("emits a sanitized single published brand when supplied by the catalog", () => {
  const tags = properties(
    productSocialPreview({ ...product, brand: "<b>Acme</b> Studio" }, "https://shop.example"),
  );
  expect(tags).toMatchObject({ "product:brand": "Acme Studio", "og:brand": "Acme Studio" });
  expect(
    properties(productSocialPreview({ ...product, brand: " " }, "https://shop.example")),
  ).not.toHaveProperty("og:brand");
});

it("emits external listed price only when the displayed price is available", () => {
  const external: CatalogProduct = {
    ...product,
    productType: "external",
    variants: [],
    external: {
      url: "https://seller.example/item",
      label: "Visit",
      price: { currency: "USD", amount: 1250 },
    },
  };
  expect(
    properties(productSocialPreview(external, "https://shop.example", undefined, true)),
  ).toMatchObject({
    "product:price:amount": "12.50",
    "product:price:currency": "USD",
    "og:price:amount": "12.50",
    "og:price:currency": "USD",
  });
  expect(
    properties(productSocialPreview(external, "https://shop.example", undefined, false)),
  ).not.toHaveProperty("product:price:amount");
  expect(
    properties(
      productSocialPreview(
        { ...external, external: { url: null, label: "Visit" } },
        "https://shop.example",
        undefined,
        true,
      ),
    ),
  ).not.toHaveProperty("product:price:amount");
});

it("emits external sale metadata only for an available displayed price", () => {
  const external: CatalogProduct = {
    ...product,
    productType: "external",
    variants: [],
    external: {
      url: "https://seller.example/item",
      label: "Visit",
      price: { currency: "USD", amount: 900 },
      regularPrice: { currency: "USD", amount: 1200 },
      onSale: true,
      saleDates: { end: "2026-12-18T04:59:59+00:00", start: "invalid" },
    },
  };
  const tags = properties(productSocialPreview(external, "https://shop.example", undefined, true));
  expect(tags).toMatchObject({
    "product:price:amount": "9.00",
    "product:sale_price:amount": "9.00",
    "og:price:amount": "12.00",
    "og:price:standard_amount": "12.00",
    "og:price:end_date": "2026-12-18T04:59:59+00:00",
  });
  expect(tags).not.toHaveProperty("og:price:start_date");
  expect(
    properties(productSocialPreview(external, "https://shop.example", undefined, false)),
  ).not.toHaveProperty("product:sale_price:amount");
});

it("uses whole yen in product price metadata", () => {
  const variants = product.variants.map((variant) => ({
    ...variant,
    price: { currency: "JPY", amount: 1400 },
  }));
  expect(
    properties(
      productSocialPreview({ ...product, variants }, "https://shop.example", undefined, true),
    ),
  ).toMatchObject({
    "product:price:amount": "1400",
    "product:price:currency": "JPY",
  });
});

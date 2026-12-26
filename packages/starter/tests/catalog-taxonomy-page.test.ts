import { expect, it } from "vite-plus/test";
import {
  resolveTaxonomyPage,
  taxonomyPageLinks,
  taxonomyPagePath,
} from "../src/catalog-taxonomy-page.ts";
import { catalogSocialPreview } from "../src/catalog-social-preview.ts";

it("creates public taxonomy paths for safe unique slugs", () => {
  const category = { id: "c1", name: "Cups", slug: "cups" };
  expect(taxonomyPagePath("category", category.slug)).toBe("/collections/category/cups");
  expect(taxonomyPagePath("tag", "café")).toBe("/collections/tag/caf%C3%A9");
  for (const slug of [null, "", "../private", "a/b", "x?token=secret"]) {
    expect(taxonomyPagePath("category", slug)).toBeNull();
  }
  expect(resolveTaxonomyPage([category], "cups")).toEqual(category);
  expect(resolveTaxonomyPage([category, { ...category, id: "c2" }], "cups")).toBeNull();
  expect(resolveTaxonomyPage([category], "missing")).toBeNull();
  expect(taxonomyPageLinks("category", [category, { ...category, id: "c2" }])).toEqual([]);
  expect(taxonomyPageLinks("category", [category])).toEqual([
    { ...category, path: "/collections/category/cups" },
  ]);
});

it("uses the dedicated path for social metadata without query credentials", () => {
  const preview = catalogSocialPreview({
    requestUrl: "https://shop.example/collections/category/cups?token=secret&page=2",
    canonicalPath: "/collections/category/cups",
    storeName: "Shop",
    storeDescription: "Shop products",
    search: { category: "c1" },
    categories: [{ id: "c1", name: "Cups" }],
    tags: [],
  });
  expect(preview.title).toBe("Cups · Shop");
  expect(preview.meta).toContainEqual({
    property: "og:url",
    content: "https://shop.example/collections/category/cups",
  });
});

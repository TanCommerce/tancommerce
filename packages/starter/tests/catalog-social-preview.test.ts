import { describe, expect, it } from "vite-plus/test";
import { catalogSocialPreview } from "../src/catalog-social-preview.ts";

const base = {
  requestUrl: "http://internal/serverFn?token=private",
  configuredOrigin: "https://shop.example",
  storeName: "Ceramic Studio",
  storeDescription: "Browse handmade ceramics.",
  image: "/assets/store.jpg",
  search: {},
  categories: [
    { id: "cups", name: "Cups" },
    { id: "plates", name: "Plates" },
  ],
  tags: [{ id: "gift", name: "Gift Ideas" }],
};

function properties(meta: ReturnType<typeof catalogSocialPreview>["meta"]) {
  return Object.fromEntries(
    meta.flatMap((tag) =>
      "property" in tag ? [[tag.property, tag.content]] : [[tag.name, tag.content]],
    ),
  );
}

describe("catalog social previews", () => {
  it("describes the shop with a safe public origin and image", () => {
    const preview = catalogSocialPreview(base);
    expect(preview.title).toBe("Ceramic Studio");
    expect(properties(preview.meta)).toEqual({
      "og:type": "website",
      "og:site_name": "Ceramic Studio",
      "og:title": "Ceramic Studio",
      "twitter:card": "summary_large_image",
      "og:url": "https://shop.example/",
      "og:description": "Browse handmade ceramics.",
      "og:image": "https://shop.example/assets/store.jpg",
      "og:image:alt": "Ceramic Studio",
    });
  });

  it("describes search results and preserves only validated public filters in the URL", () => {
    const preview = catalogSocialPreview({
      ...base,
      search: {
        q: " cups <script>secret()</script> ",
        currency: "USD",
        minPrice: "10.00",
        maxPrice: "50",
        availability: "purchasable",
        rating: "4",
      },
    });
    const meta = properties(preview.meta);
    expect(preview.title).toBe("Search: cups secret() · Ceramic Studio");
    expect(meta["og:description"]).toBe("Products matching “cups secret()” at Ceramic Studio.");
    expect(meta["og:url"]).toBe(
      "https://shop.example/?q=cups+secret%28%29&currency=USD&minPrice=10.00&maxPrice=50&availability=purchasable&rating=4",
    );
    expect(meta["og:url"]).not.toContain("token");
    expect(meta["og:url"]).not.toContain("page=");
  });

  it("uses public taxonomy names and keeps repeated selections in the canonical URL", () => {
    const preview = catalogSocialPreview({
      ...base,
      search: { categoryIds: ["cups", "plates"], tagIds: ["gift"] },
    });
    const meta = properties(preview.meta);
    expect(preview.title).toBe("Cups, Plates · Ceramic Studio");
    expect(meta["og:description"]).toBe("Browse Cups, Plates products at Ceramic Studio.");
    expect(meta["og:url"]).toBe(
      "https://shop.example/?categoryIds=cups&categoryIds=plates&tagIds=gift",
    );
    expect(meta["og:url"]).not.toContain("page=");
  });

  it("does not expose names for unknown taxonomy IDs or unsafe origins and images", () => {
    const preview = catalogSocialPreview({
      ...base,
      configuredOrigin: "file:///private",
      image: "javascript:alert(1)",
      search: { category: "unpublished-id" },
    });
    const meta = properties(preview.meta);
    expect(preview.title).toBe("Ceramic Studio");
    expect(meta).not.toHaveProperty("og:url");
    expect(meta).not.toHaveProperty("og:image");
    expect(meta["twitter:card"]).toBe("summary");
  });
});

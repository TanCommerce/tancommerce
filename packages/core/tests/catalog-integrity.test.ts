import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { inspectCatalogIntegrity } from "../src/catalog-integrity.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reports catalog relationship and SKU problems deterministically without exposing SKU values", () => {
  const result = inspectCatalogIntegrity(
    [
      { id: "variable", doc: { productType: "variable", sku: "DUP", published: true } },
      { id: "draft", doc: { published: false } },
      { id: "empty", doc: { productType: "variable", published: true } },
    ],
    [
      { id: "one", doc: { product: "variable", sku: "DUP", published: true } },
      { id: "two", doc: { product: "draft", sku: " BAD ", published: true } },
      { id: "three", doc: { product: "absent", sku: "", published: false } },
    ],
  );
  expect(result.issueCount).toBe(7);
  expect(result.issues).toEqual(
    expect.arrayContaining([
      { collection: "product", id: "variable", code: "duplicate_sku" },
      { collection: "product", id: "empty", code: "missing_published_variant" },
      { collection: "product_variant", id: "one", code: "duplicate_sku" },
      { collection: "product_variant", id: "two", code: "invalid_sku" },
      { collection: "product_variant", id: "two", code: "unpublished_parent" },
      { collection: "product_variant", id: "three", code: "invalid_sku" },
      { collection: "product_variant", id: "three", code: "missing_parent" },
    ]),
  );
  expect(JSON.stringify(result)).not.toContain("DUP");
});

it("bounds returned issues while preserving the total", () => {
  const variants = Array.from({ length: 600 }, (_, i) => ({ id: String(i), doc: {} }));
  const result = inspectCatalogIntegrity([], variants);
  expect(result.issueCount).toBe(1200);
  expect(result.issues).toHaveLength(1000);
  expect(result.truncated).toBe(true);
});

it("restricts catalog integrity to staff and reads the stored catalog", async () => {
  await commitDocument("product", "integrity-variable", {
    title: "Integrity variable",
    productType: "variable",
    published: true,
  });
  expect((await op("tancommerceGetCatalogIntegrity", { token: viewer })).status).toBe(403);
  const response = await op("tancommerceGetCatalogIntegrity", { token: staff });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      schemaVersion: 1,
      issues: expect.arrayContaining([
        { collection: "product", id: "integrity-variable", code: "missing_published_variant" },
      ]),
    },
  });
});

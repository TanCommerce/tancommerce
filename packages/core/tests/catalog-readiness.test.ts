import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("checks published catalog fields for staff without exposing hidden products", async () => {
  await commitDocument("product", "readiness-product", {
    title: "Readiness product",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "readiness-variant", {
    product: "readiness-product",
    sku: "READINESS",
    currency: "USD",
    priceCents: 0,
    gtin: "",
    published: true,
  });
  await commitDocument("product", "readiness-hidden", {
    title: "Hidden",
    catalogVisibility: "hidden",
    published: true,
  });
  expect((await op("tancommerceGetCatalogReadiness", { token: viewer })).status).toBe(403);
  const response = await op("tancommerceGetCatalogReadiness", { token: staff });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({
    result: {
      schemaVersion: 1,
      scope: "local_catalog",
      items: expect.arrayContaining([
        {
          productId: "readiness-product",
          issues: [
            { variantId: "readiness-variant", code: "missing_gtin" },
            { variantId: "readiness-variant", code: "missing_price" },
          ],
        },
      ]),
    },
  });
  expect(JSON.stringify(body)).not.toContain("readiness-hidden");
});

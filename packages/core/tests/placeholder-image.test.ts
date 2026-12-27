import { commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { readCatalogProduct } from "../src/catalog.ts";
import { loadStorePlaceholderImage, placeholderImageFromRecord } from "../src/placeholder-image.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const save = (token: string, image: string, expectedVersion = "0") =>
  op("tancommerceSavePlaceholderImageSettings", {
    token,
    method: "POST",
    input: { image, expectedVersion },
  });

it("restricts placeholder settings and rejects unsafe or stale writes", async () => {
  expect(await loadStorePlaceholderImage()).toBe("");
  expect((await op("tancommerceGetPlaceholderImageSettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer, "/api/media/example")).status).toBe(403);
  for (const image of [
    "https://example.com/image.jpg",
    "//example.com",
    "/api/media/../secret",
    "javascript:alert(1)",
  ]) {
    expect((await save(staff, image)).status).toBe(400);
  }
  expect((await save(staff, "/api/media/example")).status).toBe(200);
  expect((await save(staff, "")).status).toBe(409);
  expect(await loadStorePlaceholderImage()).toBe("/api/media/example");
  expect((await save(staff, "", "1")).status).toBe(200);
  expect(await loadStorePlaceholderImage()).toBe("");
  expect(() =>
    placeholderImageFromRecord({
      doc: {
        key: "placeholder_image",
        valueJson: "https://example.com",
        published: false,
        _revision: 1,
      },
      deletedAt: null,
    }),
  ).toThrow();
});

it("uses the store fallback only for products without their own image", async () => {
  await commitDocument("product", "plain", {
    title: "Plain",
    productType: "external",
    externalUrl: "https://example.com",
    published: true,
  });
  await commitDocument("product", "pictured", {
    title: "Pictured",
    productType: "external",
    externalUrl: "https://example.com",
    image: "/api/media/original",
    published: true,
  });
  expect((await save(staff, "/api/media/placeholder")).status).toBe(200);
  expect(await readCatalogProduct("plain")).toMatchObject({
    image: null,
    placeholderImage: "/api/media/placeholder",
  });
  const pictured = await readCatalogProduct("pictured");
  expect(pictured).toMatchObject({ image: "/api/media/original" });
  expect(pictured?.placeholderImage).toBeUndefined();
  const publicSettings = await getAs(publicContext(), {
    collection: "store_settings",
    id: "placeholder-image",
  }).catch(() => null);
  expect(publicSettings).toBeNull();
});

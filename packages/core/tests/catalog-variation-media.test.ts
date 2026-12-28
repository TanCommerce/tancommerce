import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { accessContext, closeStore, getAs, publicContext, saveAs } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("projects ordered variation media only for published product detail", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-variation-media-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
  for (const [id, published] of [
    ["shirt", true],
    ["draft-shirt", false],
  ] as const) {
    await saveAs(staff, {
      collection: "product",
      id,
      doc: { title: id, productType: "variable", image: "/parent.jpg", published },
      publish: published,
    });
    await saveAs(staff, {
      collection: "product_variant",
      id: id + "-blue",
      doc: {
        product: id,
        sku: id + "-blue",
        currency: "USD",
        priceCents: 1000,
        inventory: 4,
        isActive: true,
        image: "/blue.jpg",
        galleryImages: [{ image: "/side.jpg" }, { image: "/back.jpg" }],
        published: true,
      },
      publish: true,
    });
  }
  expect((await readCatalogProduct("shirt"))?.variants[0]).toMatchObject({
    image: "/blue.jpg",
    galleryImages: ["/side.jpg", "/back.jpg"],
  });
  expect(await readCatalogProduct("draft-shirt")).toBeNull();
  const listed = await readCatalog();
  expect(listed.map(({ id }) => id)).toEqual(["shirt"]);
  expect(listed[0]?.variants[0]).not.toHaveProperty("galleryImages");
  const raw = await getAs(publicContext(), {
    collection: "product_variant",
    id: "shirt-blue",
  });
  expect(raw?.doc).not.toHaveProperty("image");
  expect(raw?.doc).not.toHaveProperty("galleryImages");
}, 45_000);

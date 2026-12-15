import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalog, readCatalogCategories } from "../src/catalog.ts";
import { productCollection, productVariantCollection } from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("keeps existing catalog products available when category support is added to a host", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-category-upgrade-"));
  const priorProduct = {
    ...productCollection,
    fields: productCollection.fields.filter(
      (field) => field.name !== "categories" && field.name !== "tags",
    ),
  };
  defineCms(defineCmsDefinition({ collections: [priorProduct, productVariantCollection] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-sand", {
    product: "mug",
    sku: "MUG-SAND",
    priceCents: 1200,
    currency: "USD",
    inventory: 1,
    published: true,
  });
  await closeStore();

  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  expect((await readCatalog()).map((product) => product.id)).toEqual(["mug"]);
  expect(await readCatalogCategories()).toEqual([]);
}, 30_000);

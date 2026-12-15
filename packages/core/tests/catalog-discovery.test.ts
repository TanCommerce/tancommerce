import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalog } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function seedCatalog() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-discovery-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product", "blue-mug", { title: "Blue Mug", published: true });
  await commitDocument("product", "red-plate", {
    title: "Red Plate",
    description: "Handmade stoneware",
    published: true,
  });
  await commitDocument("product", "draft-mug", { title: "Secret Mug", published: false });
  for (const [id, product] of [
    ["blue", "blue-mug"],
    ["red", "red-plate"],
    ["draft", "draft-mug"],
  ]) {
    await commitDocument("product_variant", id, {
      product,
      sku: id,
      currency: "USD",
      priceCents: 1200,
      inventory: 1,
      published: true,
    });
  }
}

it("finds published products by title without returning an unpublished match", async () => {
  await seedCatalog();
  expect((await readCatalog({ search: "mUg" })).map((product) => product.id)).toEqual(["blue-mug"]);
}, 30_000);

it("finds a product by its active variant SKU without exposing inactive SKUs", async () => {
  await seedCatalog();
  await commitDocument("product_variant", "blue", {
    product: "blue-mug",
    sku: "CERAMIC-202",
    currency: "USD",
    priceCents: 1200,
    inventory: 1,
    published: true,
  });
  await commitDocument("product_variant", "hidden", {
    product: "blue-mug",
    sku: "HIDDEN-123",
    currency: "USD",
    priceCents: 1200,
    inventory: 1,
    isActive: false,
    published: true,
  });
  expect((await readCatalog({ search: "amic-20" })).map((product) => product.id)).toEqual([
    "blue-mug",
  ]);
  expect(await readCatalog({ search: "HIDDEN-123" })).toEqual([]);
}, 30_000);

it("finds a published product by description with surrounding whitespace ignored", async () => {
  await seedCatalog();
  expect((await readCatalog({ search: " STONEWARE " })).map((product) => product.id)).toEqual([
    "red-plate",
  ]);
}, 30_000);

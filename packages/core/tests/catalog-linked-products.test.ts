import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalogProductLinks } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
  dataDir = undefined;
});

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-linked-products-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, visibility, published, inventory] of [
    ["source", "visible", true, 3],
    ["cup", "visible", true, 3],
    ["plate", "catalog", true, 2],
    ["hidden", "hidden", true, 3],
    ["search", "search", true, 3],
    ["draft", "visible", false, 3],
    ["sold-out", "visible", true, 0],
  ] as const) {
    await commitDocument("product", id, { title: id, catalogVisibility: visibility, published });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-sku`,
      currency: "USD",
      priceCents: 1000,
      inventory,
      published: true,
    });
  }
  await commitDocument("product", "source", {
    title: "source",
    published: true,
    upsells: ["plate", "hidden", "draft", "search", "cup", "sold-out"],
    crossSells: ["cup", "plate"],
  });
}

it("resolves ordered public links and excludes unpublished or catalog-hidden targets", async () => {
  await setup();
  const links = await readCatalogProductLinks("source");
  expect(links.upsells.map(({ id }) => id)).toEqual(["plate", "cup", "sold-out"]);
  expect(links.crossSells.map(({ id }) => id)).toEqual(["cup", "plate"]);
  expect(await readCatalogProductLinks("draft")).toEqual({ upsells: [], crossSells: [] });
  const publicSource = await getAs(publicContext(), { collection: "product", id: "source" });
  expect(publicSource?.doc).not.toHaveProperty("upsells");
  expect(publicSource?.doc).not.toHaveProperty("crossSells");
});

it("honors the store's hide-out-of-stock policy and rejects self or duplicate links", async () => {
  await setup();
  await commitDocument("store_settings", "stock-display", {
    key: "stock_display",
    valueJson: JSON.stringify({
      hideOutOfStock: true,
      stockDisplayFormat: "no_amount",
      lowStockThreshold: 2,
    }),
    published: false,
  });
  expect((await readCatalogProductLinks("source")).upsells.map(({ id }) => id)).toEqual([
    "plate",
    "cup",
  ]);
  for (const upsells of [["source"], ["cup", "cup"]]) {
    await expect(
      commitDocument("product", "source", { title: "source", published: true, upsells }),
    ).rejects.toThrow();
  }
});

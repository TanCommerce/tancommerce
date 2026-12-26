import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog, readCatalog } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("ranks title matches before description matches and filters terms before pagination", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-search-relevance-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, title, description, published] of [
    ["a", "Blue Mug", "", true],
    ["b", "Mug in blue", "", true],
    ["c", "Cup", "Blue Mug ceramic", true],
    ["d", "Blue Mug chipped", "", true],
    ["e", "Blue Mug secret", "", false],
  ] as const) {
    await commitDocument("product", id, { title, description, published });
    await commitDocument("product_variant", id, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  const first = await browseCatalog({ search: "blue mug -chipped", page: 1, pageSize: 2 });
  expect(first.items.map(({ id }) => id)).toEqual(["b", "a"]);
  expect(first.total).toBe(3);
  const second = await browseCatalog({ search: "blue mug -chipped", page: 2, pageSize: 2 });
  expect(second.items.map(({ id }) => id)).toEqual(["c"]);
  expect((await readCatalog({ search: '"blue mug" -chipped' })).map(({ id }) => id).sort()).toEqual(
    ["a", "c"],
  );
  const excluded = await browseCatalog({ search: "-chipped", page: 1, pageSize: 10 });
  const defaultOrder = await browseCatalog({
    search: "-chipped",
    page: 1,
    pageSize: 10,
    order: "menu-order",
  });
  expect(excluded.items.map(({ id }) => id)).toEqual(defaultOrder.items.map(({ id }) => id));
}, 30_000);

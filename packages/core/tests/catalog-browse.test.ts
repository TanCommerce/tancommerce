import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("sorts the published catalog with deterministic ties and paginates after filters", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-browse-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "hidden", { name: "Hidden", published: false });
  for (const [id, title, published, categories] of [
    ["z-mug", "Mug", true, ["cups"]],
    ["a-mug", "mug", true, ["cups"]],
    ["plate", "Plate", true, []],
    ["draft", "A secret", false, ["cups"]],
  ] as const) {
    await commitDocument("product", id, { title, categories, published });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }
  const options = { page: 1, pageSize: 2, order: "title-asc" } as const;
  const first = await browseCatalog(options);
  expect(first.items.map(({ id }) => id)).toEqual(["a-mug", "z-mug"]);
  expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2, pageCount: 2 });
  expect((await browseCatalog({ ...options, page: 2 })).items.map(({ id }) => id)).toEqual([
    "plate",
  ]);
  expect(
    (await browseCatalog({ ...options, order: "title-desc" })).items.map(({ id }) => id),
  ).toEqual(["plate", "a-mug"]);
  expect(
    (
      await browseCatalog({ ...options, categoryId: "cups", search: "mug", pageSize: 1, page: 2 })
    ).items.map(({ id }) => id),
  ).toEqual(["z-mug"]);
  expect(await browseCatalog({ ...options, categoryId: "hidden" })).toMatchObject({
    items: [],
    total: 0,
    pageCount: 0,
  });
  expect(await browseCatalog({ ...options, page: 999 })).toMatchObject({
    items: [],
    total: 3,
    pageCount: 2,
  });
}, 30_000);

it("rejects invalid page, page size and ordering rather than expanding the result set", async () => {
  for (const page of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await expect(browseCatalog({ page, pageSize: 2, order: "title-asc" })).rejects.toThrow();
  }
  for (const pageSize of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await expect(browseCatalog({ page: 1, pageSize, order: "title-asc" })).rejects.toThrow();
  }
  // @ts-expect-error Exercise runtime validation for JavaScript callers.
  const invalidOrder = browseCatalog({ page: 1, pageSize: 2, order: "unknown" });
  await expect(invalidOrder).rejects.toThrow();
});

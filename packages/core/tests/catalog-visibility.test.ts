import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  getAs,
  publicContext,
  saveAs,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog, readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { productCollection } from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

function staffContext() {
  return accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
}

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-visibility-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });

  for (const [id, title, catalogVisibility, published] of [
    ["visible", "Visible item", undefined, true],
    ["shop-only", "Shop-only item", "catalog", true],
    ["search-only", "Search-only item", "search", true],
    ["hidden", "Direct-link item", "hidden", true],
    ["draft", "Draft item", "visible", false],
  ] as const) {
    await commitDocument("product", id, {
      title,
      ...(catalogVisibility ? { catalogVisibility } : null),
      published,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-sku`,
      currency: "USD",
      priceCents: 1200,
      inventory: 2,
      published: true,
    });
  }
}

it("separates shop and search results while retaining legacy products as visible", async () => {
  await setup();

  expect((await readCatalog()).map(({ id }) => id).sort()).toEqual(["shop-only", "visible"]);
  expect((await readCatalog({ search: "item" })).map(({ id }) => id).sort()).toEqual([
    "search-only",
    "visible",
  ]);
  expect(
    (
      await browseCatalog({
        page: 1,
        pageSize: 10,
        order: "title-asc",
        search: "item",
      })
    ).items.map(({ id }) => id),
  ).toContain("search-only");
  expect(await readCatalog({ search: "direct-link" })).toEqual([]);
}, 30_000);

it("resolves hidden products by direct URL but never exposes unpublished products", async () => {
  await setup();

  await expect(readCatalogProduct("hidden")).resolves.toMatchObject({
    id: "hidden",
    title: "Direct-link item",
  });
  await expect(readCatalogProduct("draft")).resolves.toBeNull();
  await expect(readCatalogProduct("missing")).resolves.toBeNull();
  expect((await readCatalog({ search: "direct-link" })).map(({ id }) => id)).toEqual([]);
}, 30_000);

it("makes catalog visibility staff-editable, defaults new and legacy products, and rejects invalid modes", async () => {
  await setup();
  const field = productCollection.fields.find((entry) => entry.name === "catalogVisibility");
  expect(field).toMatchObject({
    defaultValue: "visible",
    options: [
      { value: "visible", label: "Shop and search" },
      { value: "catalog", label: "Shop only" },
      { value: "search", label: "Search only" },
      { value: "hidden", label: "Direct link only" },
    ],
  });

  await expect(
    saveAs(publicContext(), {
      collection: "product",
      id: "forged",
      doc: { title: "Forged", catalogVisibility: "hidden", published: true },
      publish: true,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

  await saveAs(staffContext(), {
    collection: "product",
    id: "search-only",
    doc: { catalogVisibility: "catalog" },
    publish: true,
  });
  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "search-only",
    populate: false,
  });
  expect(publicProduct?.doc.catalogVisibility).toBe("catalog");
  await expect(
    getAs(staffContext(), {
      collection: "product",
      id: "search-only",
      populate: false,
    }),
  ).resolves.toMatchObject({ doc: { catalogVisibility: "catalog" } });
  expect((await readCatalog()).map(({ id }) => id)).toContain("search-only");
  expect((await readCatalog({ search: "item" })).map(({ id }) => id)).not.toContain("search-only");

  await expect(
    saveAs(staffContext(), {
      collection: "product",
      id: "search-only",
      doc: { catalogVisibility: "private" },
    }),
  ).rejects.toThrow("Invalid product document");
}, 30_000);

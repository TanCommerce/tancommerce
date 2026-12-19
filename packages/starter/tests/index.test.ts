import { afterEach, expect, it } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { handleMediaApi } from "@tanstack/cms-api";
import {
  closeStore,
  commitDocument,
  listAs,
  publicContext,
  saveMedia,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import { readCatalog, readCatalogProduct } from "tancommerce/catalog";
import { definition } from "../src/cms.catalog.ts";
import { readCatalogView } from "../src/catalog-view.ts";

let dataDir: string | undefined;
const catalogApi = await import("tancommerce/catalog");

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("shows public variants with their stored prices and hides drafts and inactive variants", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-test-"));
  defineCms(definition, {
    blockTypes: [],
    plugins: [tancommerce()],
    storage: createPgliteStorage,
    dataDir,
  });
  await commitDocument("product", "kettle", {
    title: "Pour-over kettle",
    image: "https://example.com/kettle.jpg",
    published: true,
  });
  await commitDocument("product", "hidden", { title: "Draft", published: false });

  const variant = { product: "kettle", priceCents: 8500, currency: "USD", inventory: 4 };
  await commitDocument("product_variant", "blue", { ...variant, sku: "BLUE", published: true });
  await commitDocument("product_variant", "red", {
    ...variant,
    sku: "RED",
    inventory: 0,
    published: true,
  });
  await commitDocument("product_variant", "draft", { ...variant, sku: "DRAFT", published: false });
  await commitDocument("product_variant", "disabled", {
    ...variant,
    sku: "DISABLED",
    isActive: false,
    published: true,
  });
  await commitDocument("product_variant", "draft-parent", {
    ...variant,
    sku: "HIDDEN",
    product: "hidden",
    published: true,
  });

  const result = await readCatalog();
  expect(result.map(({ title }) => title)).toEqual(["Pour-over kettle"]);
  expect(result[0]).toMatchObject({ image: "https://example.com/kettle.jpg" });
  expect(result[0]?.variants).toEqual(
    expect.arrayContaining([
      {
        id: "blue",
        sku: "BLUE",
        price: { amount: 8500, currency: "USD" },
        inStock: true,
        stockDisplay: { quantity: 4, low: false },
      },
      { id: "red", sku: "RED", price: { amount: 8500, currency: "USD" }, inStock: false },
    ]),
  );
  expect(result[0]?.variants).toHaveLength(2);
  await expect(listAs(publicContext(), { collection: "order" })).resolves.toMatchObject({
    items: [],
  });
  await expect(listAs(publicContext(), { collection: "cart" })).resolves.toMatchObject({
    items: [],
  });
}, 20_000);

it("keeps published hidden products reachable by their direct product route", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-hidden-product-route-"));
  defineCms(definition, {
    blockTypes: [],
    plugins: [tancommerce()],
    storage: createPgliteStorage,
    dataDir,
  });
  await commitDocument("product", "hidden-product", {
    title: "Direct-link product",
    catalogVisibility: "hidden",
    published: true,
  });
  await commitDocument("product", "draft-product", {
    title: "Unpublished product",
    catalogVisibility: "hidden",
    published: false,
  });
  await commitDocument("product_variant", "hidden-variant", {
    product: "hidden-product",
    sku: "HIDDEN-001",
    currency: "USD",
    priceCents: 1200,
    inventory: 1,
    published: true,
  });

  expect(await readCatalog()).toEqual([]);
  await expect(readCatalogProduct("hidden-product")).resolves.toMatchObject({
    id: "hidden-product",
    title: "Direct-link product",
  });
  await expect(readCatalogProduct("draft-product")).resolves.toBeNull();
}, 20_000);

it.skipIf(!("readCatalogCategories" in catalogApi))(
  "browses public category descendants with search without exposing draft categories",
  async () => {
    dataDir = await mkdtemp(join(tmpdir(), "tancommerce-category-view-"));
    defineCms(definition, {
      blockTypes: [],
      plugins: [tancommerce()],
      storage: createPgliteStorage,
      dataDir,
    });
    await commitDocument("product_category", "table", { name: "Tableware", published: true });
    await commitDocument("product_category", "cups", {
      name: "Cups",
      parent: "table",
      published: true,
    });
    await commitDocument("product_category", "draft", { name: "Draft", published: false });
    await commitDocument("product", "mug", { title: "Mug", categories: ["cups"], published: true });
    await commitDocument("product", "plate", { title: "Plate", published: true });
    await commitDocument("product_variant", "mug-variant", {
      product: "mug",
      sku: "MUG",
      priceCents: 1000,
      currency: "USD",
      inventory: 1,
      published: true,
    });
    await commitDocument("product_variant", "plate-variant", {
      product: "plate",
      sku: "PLATE",
      priceCents: 2000,
      currency: "USD",
      inventory: 1,
      published: true,
    });
    const view = await readCatalogView(catalogApi, { q: "mug", category: "table" });
    expect(view.categories.map(({ id }) => id).sort()).toEqual(["cups", "table"]);
    expect(view.products.map(({ id }) => id)).toEqual(["mug"]);
    expect(view.catalog.map(({ id }) => id)).toEqual(["mug"]);
    expect((await readCatalogView(catalogApi, { q: "", category: "draft" })).products).toEqual([]);
  },
  20_000,
);

it.skipIf(!("browseCatalog" in catalogApi))(
  "browses stable pages from a real CMS without returning unrelated products",
  async () => {
    dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-pages-"));
    defineCms(definition, {
      blockTypes: [],
      plugins: [tancommerce()],
      storage: createPgliteStorage,
      dataDir,
    });
    for (let i = 1; i <= 13; i++) {
      const id = `cup-${String(i).padStart(2, "0")}`;
      await commitDocument("product", id, {
        title: `Cup ${String(i).padStart(2, "0")}`,
        published: true,
      });
      await commitDocument("product_variant", `${id}-variant`, {
        product: id,
        sku: id,
        priceCents: 1000,
        currency: "USD",
        inventory: 1,
        published: true,
      });
    }
    const first = await readCatalogView(catalogApi, {
      q: "cup",
      category: "",
      page: 1,
      order: "title-asc",
    });
    expect(first.products).toHaveLength(12);
    expect(first.products[0]?.id).toBe("cup-01");
    expect(first.pagination).toMatchObject({ total: 13, pageCount: 2 });
    const second = await readCatalogView(catalogApi, {
      q: "cup",
      category: "",
      page: 2,
      order: "title-asc",
    });
    expect(second.products.map(({ id }) => id)).toEqual(["cup-13"]);
    expect(second.catalog).toHaveLength(1);
    const descending = await readCatalogView(catalogApi, {
      q: "cup",
      category: "",
      page: 1,
      order: "title-desc",
    });
    expect(descending.products[0]?.id).toBe("cup-13");
  },
  30_000,
);

it("returns a published product's CMS media URL and serves its image", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-media-test-"));
  defineCms(definition, {
    blockTypes: [],
    plugins: [tancommerce()],
    storage: createPgliteStorage,
    dataDir,
  });
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aN8AAAAASUVORK5CYII=",
    "base64",
  );
  const media = await saveMedia(bytes, { filename: "mug.png", alt: "A mug" });
  await commitDocument("product", "mug", { title: "Mug", image: media.url, published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    priceCents: 2300,
    currency: "USD",
    inventory: 2,
    published: true,
  });
  const [product] = await readCatalog();
  expect(product?.image).toBe(media.url);
  const response = await handleMediaApi(new Request(`https://shop.example${media.url}`), media.id);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(bytes));
}, 20_000);

it.skipIf(!("readCatalogTags" in catalogApi))(
  "browses published product tags together with categories and search",
  async () => {
    dataDir = await mkdtemp(join(tmpdir(), "tancommerce-tag-view-"));
    defineCms(definition, {
      blockTypes: [],
      plugins: [tancommerce()],
      storage: createPgliteStorage,
      dataDir,
    });
    await commitDocument("product_category", "cups", { name: "Cups", published: true });
    await commitDocument("product_tag", "ceramic", { name: "Ceramic", published: true });
    await commitDocument("product_tag", "private-tag", { name: "Private", published: false });
    await commitDocument("product", "mug", {
      title: "Blue Mug",
      categories: ["cups"],
      tags: ["ceramic", "private-tag"],
      published: true,
    });
    await commitDocument("product", "plate", { title: "Red Plate", published: true });
    for (const id of ["mug", "plate"]) {
      await commitDocument("product_variant", `${id}-variant`, {
        product: id,
        sku: id,
        priceCents: 1000,
        currency: "USD",
        inventory: 1,
        published: true,
      });
    }
    const view = await readCatalogView(catalogApi, { q: "mug", category: "cups", tag: "ceramic" });
    expect(view.tags.map(({ id }) => id)).toEqual(["ceramic"]);
    expect(view.products.map(({ id }) => id)).toEqual(["mug"]);
    expect(view.catalog.map(({ id }) => id)).toEqual(["mug"]);
    expect(
      (await readCatalogView(catalogApi, { q: "", category: "", tag: "private-tag" })).products,
    ).toEqual([]);
  },
  30_000,
);

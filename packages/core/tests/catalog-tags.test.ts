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
  listAs,
  publicContext,
  saveAs,
  searchAs,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog, readCatalog, readCatalogTags } from "../src/catalog.ts";
import {
  productCategoryCollection,
  productCollection,
  productVariantCollection,
} from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function seed() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-tags-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, title, published] of [
    ["mug", "Blue Mug", true],
    ["plate", "Red Plate", true],
    ["secret", "Secret Mug", false],
  ] as const) {
    await commitDocument("product", id, { title, published });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-sku`,
      currency: "USD",
      priceCents: 1200,
      inventory: 1,
      published: true,
    });
  }
}

it("lists only published tags in stable order and filters only published products", async () => {
  await seed();
  await commitDocument("product_tag", "z", { name: "Ceramic", published: true });
  await commitDocument("product_tag", "a", { name: "Ceramic", published: true });
  await commitDocument("product_tag", "hidden", { name: "Hidden", published: false });
  await commitDocument("product", "mug", {
    title: "Blue Mug",
    tags: ["a", "hidden"],
    published: true,
  });
  await commitDocument("product", "secret", { title: "Secret Mug", tags: ["a"], published: false });
  expect((await readCatalogTags()).map((tag) => tag.id)).toEqual(["a", "z"]);
  expect((await readCatalog({ tagId: "a" })).map((product) => product.id)).toEqual(["mug"]);
  expect(await readCatalog({ tagId: "hidden" })).toEqual([]);
  expect(await readCatalog({ tagId: "unknown" })).toEqual([]);
}, 30_000);

it("intersects tag, category and search before ordering and paging", async () => {
  await seed();
  await commitDocument("product_tag", "ceramic", { name: "Ceramic", published: true });
  await commitDocument("product_category", "tableware", { name: "Tableware", published: true });
  await commitDocument("product", "mug", {
    title: "Blue Mug",
    tags: ["ceramic"],
    categories: ["tableware"],
    published: true,
  });
  await commitDocument("product", "plate", {
    title: "Red Plate",
    tags: ["ceramic"],
    published: true,
  });
  const result = await browseCatalog({
    tagId: "ceramic",
    categoryId: "tableware",
    search: "mug",
    page: 1,
    pageSize: 1,
    order: "title-asc",
  });
  expect(result.total).toBe(1);
  expect(result.items.map((product) => product.id)).toEqual(["mug"]);
}, 30_000);

it("allows staff tag assignment without leaking unpublished tag IDs or allowing anonymous writes", async () => {
  await seed();
  await commitDocument("product_tag", "hidden-tag-id", { name: "Hidden", published: false });
  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish", "review.decide"],
    },
  });
  await expect(
    saveAs(publicContext(), { collection: "product_tag", id: "forged", doc: { name: "Forged" } }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await saveAs(staff, {
    collection: "product_tag",
    id: "public",
    doc: { name: "Public", published: true },
  });
  const product = await saveAs(staff, {
    collection: "product",
    id: "mug",
    doc: { tags: ["public", "hidden-tag-id"] },
    publish: true,
  });
  expect(product.doc.tags).toEqual(["public", "hidden-tag-id"]);
  expect((await readCatalog({ tagId: "public" })).map((item) => item.id)).toEqual(["mug"]);
  const listed = await listAs(publicContext(), { collection: "product", populate: false });
  const direct = await getAs(publicContext(), { collection: "product", id: "mug" });
  const searched = await searchAs(publicContext(), { collection: "product", query: "Blue" });
  expect(JSON.stringify([listed, direct, searched])).not.toContain("hidden-tag-id");
  expect(
    (await searchAs(publicContext(), { collection: "product", query: "hidden-tag-id" })).items,
  ).toEqual([]);
  expect(
    (await listAs(publicContext(), { collection: "product_tag" })).items.map((tag) => tag.id),
  ).toEqual(["public"]);
  await expect(
    listAs(publicContext(), { collection: "product", where: { tags: "hidden-tag-id" } }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
}, 30_000);

it("keeps existing products and categories accessible when a host adds tags", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-tag-upgrade-"));
  const priorProduct = {
    ...productCollection,
    fields: productCollection.fields.filter((field) => field.name !== "tags"),
  };
  defineCms(
    defineCmsDefinition({
      collections: [productCategoryCollection, priorProduct, productVariantCollection],
    }),
    {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
    },
  );
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product", "mug", { title: "Mug", categories: ["cups"], published: true });
  await commitDocument("product_variant", "mug-variant", {
    product: "mug",
    sku: "MUG",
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
  expect((await readCatalog({ categoryId: "cups" })).map((item) => item.id)).toEqual(["mug"]);
  expect(await readCatalogTags()).toEqual([]);
  expect(await readCatalog({ tagId: "unknown" })).toEqual([]);
}, 30_000);

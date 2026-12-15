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
import { readCatalog, readCatalogCategories } from "../src/catalog.ts";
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

it("does not return unrelated products for an unknown category", async () => {
  await seedCatalog();
  expect(await readCatalog({ categoryId: "unknown-category" })).toEqual([]);
}, 30_000);

it("filters published products by a published category", async () => {
  await seedCatalog();
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product", "blue-mug", {
    title: "Blue Mug",
    categories: ["cups"],
    published: true,
  });
  expect((await readCatalog({ categoryId: "cups" })).map((product) => product.id)).toEqual([
    "blue-mug",
  ]);
}, 30_000);

it("includes products assigned to a published child when browsing its parent category", async () => {
  await seedCatalog();
  await commitDocument("product_category", "drinkware", { name: "Drinkware", published: true });
  await commitDocument("product_category", "cups", {
    name: "Cups",
    parent: "drinkware",
    published: true,
  });
  await commitDocument("product", "blue-mug", {
    title: "Blue Mug",
    categories: ["cups"],
    published: true,
  });
  expect((await readCatalog({ categoryId: "drinkware" })).map((product) => product.id)).toEqual([
    "blue-mug",
  ]);
}, 30_000);

it("does not show a product through an unpublished category filter", async () => {
  await seedCatalog();
  await commitDocument("product_category", "private-cups", {
    name: "Private cups",
    published: false,
  });
  await commitDocument("product", "blue-mug", {
    title: "Blue Mug",
    categories: ["private-cups"],
    published: true,
  });
  expect(await readCatalog({ categoryId: "private-cups" })).toEqual([]);
  const publicProducts = await listAs(publicContext(), { collection: "product", populate: false });
  const mug = publicProducts.items.find((product) => product.id === "blue-mug");
  expect(JSON.stringify(mug?.doc)).not.toContain("private-cups");
  const direct = await getAs(publicContext(), { collection: "product", id: "blue-mug" });
  expect(JSON.stringify(direct)).not.toContain("private-cups");
  const search = await searchAs(publicContext(), { collection: "product", query: "Blue" });
  expect(JSON.stringify(search)).not.toContain("private-cups");
  const hiddenSearch = await searchAs(publicContext(), {
    collection: "product",
    query: "private-cups",
  });
  expect(hiddenSearch.items).toEqual([]);
  await expect(
    listAs(publicContext(), { collection: "product", where: { categories: "private-cups" } }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
}, 30_000);

it("lists published categories for storefront navigation without exposing drafts", async () => {
  await seedCatalog();
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "hidden", { name: "Hidden", published: false });
  const categories = await readCatalogCategories();
  expect(categories.map((category) => category.id)).toEqual(["cups"]);
  expect(categories[0]?.name).toBe("Cups");
}, 30_000);

it("lists categories in a stable name and identifier order", async () => {
  await seedCatalog();
  await commitDocument("product_category", "z-cups", { name: "Cups", published: true });
  await commitDocument("product_category", "a-cups", { name: "Cups", published: true });
  await commitDocument("product_category", "plates", { name: "Plates", published: true });
  expect((await readCatalogCategories()).map((category) => category.id)).toEqual([
    "a-cups",
    "z-cups",
    "plates",
  ]);
}, 30_000);

it("does not expose an unpublished parent in the public category list", async () => {
  await seedCatalog();
  await commitDocument("product_category", "secret-parent", { name: "Secret", published: false });
  await commitDocument("product_category", "cups", {
    name: "Cups",
    parent: "secret-parent",
    published: true,
  });
  expect(await readCatalogCategories()).toEqual([
    expect.objectContaining({ id: "cups", parentId: null }),
  ]);
  const publicCategories = await listAs(publicContext(), {
    collection: "product_category",
    populate: false,
  });
  expect(JSON.stringify(publicCategories.items)).not.toContain("secret-parent");
}, 30_000);

it("applies search within the selected category", async () => {
  await seedCatalog();
  await commitDocument("product_category", "tableware", { name: "Tableware", published: true });
  await commitDocument("product", "blue-mug", {
    title: "Blue Mug",
    categories: ["tableware"],
    published: true,
  });
  await commitDocument("product", "red-plate", {
    title: "Red Plate",
    categories: ["tableware"],
    published: true,
  });
  expect(
    (await readCatalog({ categoryId: "tableware", search: "plate" })).map((product) => product.id),
  ).toEqual(["red-plate"]);
}, 30_000);

it("allows staff to author categories while denying anonymous writes", async () => {
  await seedCatalog();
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
    saveAs(publicContext(), {
      collection: "product_category",
      id: "forged",
      doc: { name: "Forged" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  const result = await saveAs(staff, {
    collection: "product_category",
    id: "cups",
    doc: { name: "Cups", published: true },
  });
  expect(result.doc.name).toBe("Cups");
  const product = await saveAs(staff, {
    collection: "product",
    id: "blue-mug",
    doc: { categories: ["cups"] },
    publish: true,
  });
  expect(product.doc.categories).toEqual(["cups"]);
  expect((await readCatalog({ categoryId: "cups" })).map((item) => item.id)).toEqual(["blue-mug"]);
}, 30_000);

it("terminates and returns a product once when stored category links form a cycle", async () => {
  await seedCatalog();
  await commitDocument("product_category", "a", { name: "A", published: true });
  await commitDocument("product_category", "b", { name: "B", parent: "a", published: true });
  await commitDocument("product_category", "a", { name: "A", parent: "b", published: true });
  await commitDocument("product", "blue-mug", {
    title: "Blue Mug",
    categories: ["a", "b"],
    published: true,
  });
  expect((await readCatalog({ categoryId: "a" })).map((product) => product.id)).toEqual([
    "blue-mug",
  ]);
}, 30_000);

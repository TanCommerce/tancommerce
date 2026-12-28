import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { accessContext, closeStore, getAs, publicContext, saveAs } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog, readCatalogAttributes } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("uses newly published and renamed attributes in the same request", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-attribute-authoring-"));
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
  await expect(
    saveAs(publicContext(), {
      collection: "product_attribute",
      id: "forged",
      doc: { name: "Forged" },
      publish: true,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await saveAs(staff, {
    collection: "product_attribute",
    id: "color",
    doc: { name: "Color", slug: "color", published: true },
    publish: true,
  });
  await saveAs(staff, {
    collection: "product_attribute_term",
    id: "blue",
    doc: { name: "Blue", attribute: "color", published: true },
    publish: true,
  });
  await saveAs(staff, {
    collection: "product",
    id: "shirt",
    doc: { title: "Shirt", attributeTerms: ["blue"], published: true },
    publish: true,
  });
  await saveAs(staff, {
    collection: "product_variant",
    id: "shirt-variant",
    doc: {
      product: "shirt",
      sku: "shirt",
      currency: "USD",
      priceCents: 1000,
      inventory: 4,
      isActive: true,
      published: true,
    },
    publish: true,
  });
  expect(await readCatalogAttributes()).toEqual([
    { id: "color", name: "Color", terms: [{ id: "blue", name: "Blue" }] },
  ]);
  await saveAs(staff, {
    collection: "product_attribute",
    id: "color",
    doc: { name: "Colour", slug: "colour" },
    publish: true,
  });
  expect(await readCatalogAttributes()).toEqual([
    { id: "color", name: "Colour", terms: [{ id: "blue", name: "Blue" }] },
  ]);
  expect(
    (await getAs(publicContext(), { collection: "product_attribute", id: "color" }))?.doc?.slug,
  ).toBe("colour");
  await expect(
    saveAs(publicContext(), {
      collection: "product_attribute",
      id: "color",
      doc: { name: "Forged" },
      publish: true,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await saveAs(staff, {
    collection: "product_attribute_term",
    id: "red",
    doc: { name: "Red", attribute: "color", published: true },
    publish: true,
  });
  await saveAs(staff, {
    collection: "product",
    id: "shirt",
    doc: { attributeTerms: ["blue", "red"] },
    publish: true,
  });
  const results = await browseCatalog({
    page: 1,
    pageSize: 10,
    order: "title-asc",
    attributeTermIds: ["red"],
  });
  expect(results.items.map(({ id }) => id)).toEqual(["shirt"]);
  await saveAs(staff, {
    collection: "product_attribute",
    id: "color",
    doc: { published: false },
    publish: true,
  });
  expect(await readCatalogAttributes()).toEqual([]);
  expect(
    (
      await browseCatalog({
        page: 1,
        pageSize: 10,
        order: "title-asc",
        attributeTermIds: ["red"],
      })
    ).total,
  ).toBe(0);
}, 45_000);

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalogVariationOptions, resolveCatalogVariation } from "../src/catalog.ts";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("resolves only unique published exact variations for a public variable product", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-variation-selection-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const id of ["color", "size"]) {
    await commitDocument("product_attribute", id, { name: id, published: true });
  }
  for (const [id, attribute, published] of [
    ["red", "color", true],
    ["blue", "color", true],
    ["large", "size", true],
    ["hidden", "size", false],
  ] as const) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published });
  }
  for (const [id, productType, attributeTerms, published] of [
    ["shirt", "variable", ["red", "blue", "large"], true],
    ["draft", "variable", ["red", "large"], false],
    ["simple", "simple", ["red", "large"], true],
    ["private-term", "variable", ["red", "hidden"], true],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      productType,
      attributeTerms: [...attributeTerms],
      published,
    });
  }
  for (const [id, product, terms, published, isActive] of [
    ["red-shirt", "shirt", ["red", "large"], true, true],
    ["blue-shirt", "shirt", ["blue", "large"], true, true],
    ["draft-variant", "shirt", ["red", "large"], false, true],
    ["disabled", "shirt", ["red", "large"], true, false],
    ["foreign", "draft", ["red", "large"], true, true],
  ] as const) {
    await commitDocument("product_variant", id, {
      product,
      sku: id,
      variationAttributeTerms: [...terms],
      published,
      isActive,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
    });
  }
  expect(
    (await readCatalogVariationOptions("shirt")).map(({ id, terms }) => [
      id,
      terms.map((term) => term.id),
    ]),
  ).toEqual([
    ["color", ["blue", "red"]],
    ["size", ["large"]],
  ]);
  expect(await resolveCatalogVariation("shirt", ["large", "red"])).toEqual({
    id: "red-shirt",
    sku: "red-shirt",
  });
  expect(await resolveCatalogVariation("shirt", ["blue", "large"])).toEqual({
    id: "blue-shirt",
    sku: "blue-shirt",
  });
  for (const selection of [
    [],
    ["red"],
    ["red", "blue"],
    ["red", "red"],
    ["red", "hidden"],
    ["red", "large", "unknown"],
  ]) {
    expect(await resolveCatalogVariation("shirt", selection)).toBeNull();
  }
  for (const product of ["draft", "simple", "private-term", "unknown"]) {
    expect(await readCatalogVariationOptions(product)).toEqual([]);
    expect(await resolveCatalogVariation(product, ["red", "large"])).toBeNull();
  }
  await commitDocument("product_variant", "duplicate", {
    product: "shirt",
    sku: "duplicate",
    variationAttributeTerms: ["red", "large"],
    published: true,
    isActive: true,
    currency: "USD",
    priceCents: 100,
    inventory: 1,
  });
  expect(await resolveCatalogVariation("shirt", ["red", "large"])).toBeNull();
});

const createSelectionVariant = (
  id: string,
  terms: Array<string>,
  any: Array<string>,
  order: number,
  published = true,
) =>
  commitDocument("product_variant", id, {
    product: "shirt",
    sku: id,
    variationAttributeTerms: terms,
    variationAnyAttributes: any,
    variationMenuOrder: order,
    published,
    isActive: true,
    currency: "USD",
    priceCents: 100,
    inventory: 1,
  });

it("orders explicitly configured wildcard variations and rejects ambiguous or invalid matches", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-wildcard-variation-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const id of ["color", "size"]) {
    await commitDocument("product_attribute", id, { name: id, published: true });
  }
  for (const [id, attribute] of [
    ["red", "color"],
    ["blue", "color"],
    ["large", "size"],
  ]) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published: true });
  }
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["red", "blue", "large"],
    published: true,
  });
  await createSelectionVariant("any-color", ["large"], ["color"], 10);
  await createSelectionVariant("red", ["red", "large"], [], 5);
  await createSelectionVariant("invalid", ["red"], ["color"], 0);
  await createSelectionVariant("draft", [], ["color", "size"], -1, false);
  expect((await readCatalogVariationOptions("shirt")).length).toBe(2);
  expect(await resolveCatalogVariation("shirt", ["red", "large"])).toEqual({
    id: "red",
    sku: "red",
  });
  expect(await resolveCatalogVariation("shirt", ["blue", "large"])).toEqual({
    id: "any-color",
    sku: "any-color",
    requiresSelection: true,
  });
  await expect(loadCatalogSelection("any-color", 1)).rejects.toMatchObject({
    details: { reason: "VARIATION_SELECTION_NOT_SUPPORTED" },
  });
  await createSelectionVariant("first-any", [], ["color", "size"], 1);
  expect(await resolveCatalogVariation("shirt", ["red", "large"])).toEqual({
    id: "first-any",
    sku: "first-any",
    requiresSelection: true,
  });
  await createSelectionVariant("tie", ["red", "large"], [], 1);
  expect(await resolveCatalogVariation("shirt", ["red", "large"])).toBeNull();
  expect(await resolveCatalogVariation("shirt", ["blue"])).toBeNull();
});

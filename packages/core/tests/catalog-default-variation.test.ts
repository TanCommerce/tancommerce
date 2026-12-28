import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { accessContext, closeStore, getAs, publicContext, saveAs } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalogDefaultVariationTerms, resolveCatalogVariation } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("publishes only valid assigned variation defaults and fails closed on stale choices", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-default-variation-"));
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
  const save = (collection: string, id: string, doc: Parameters<typeof saveAs>[1]["doc"]) =>
    saveAs(staff, { collection, id, doc, publish: true });
  for (const id of ["color", "size"]) {
    await save("product_attribute", id, { name: id, published: true });
  }
  for (const [id, attribute] of [
    ["red", "color"],
    ["blue", "color"],
    ["large", "size"],
  ]) {
    await save("product_attribute_term", id, { name: id, attribute, published: true });
  }
  const product = {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["red", "blue", "large"],
    defaultVariationTerms: ["red", "large"],
    published: true,
  };
  await save("product", "shirt", product);
  await save("product_variant", "red-shirt", {
    product: "shirt",
    sku: "RED",
    variationAttributeTerms: ["red", "large"],
    currency: "USD",
    priceCents: 100,
    inventory: 1,
    published: true,
    isActive: true,
  });
  expect(await readCatalogDefaultVariationTerms("shirt")).toEqual(["red", "large"]);
  expect(await resolveCatalogVariation("shirt", ["red", "large"])).toMatchObject({
    id: "red-shirt",
  });
  expect(
    (await getAs(publicContext(), { collection: "product", id: "shirt" }))?.doc,
  ).not.toHaveProperty("defaultVariationTerms");
  await expect(
    saveAs(publicContext(), {
      collection: "product",
      id: "shirt",
      doc: { defaultVariationTerms: ["blue"] },
      publish: true,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(save("product", "shirt", { defaultVariationTerms: ["foreign"] })).rejects.toThrow();
  await save("product", "shirt", { defaultVariationTerms: ["red"] });
  expect(await readCatalogDefaultVariationTerms("shirt")).toEqual(["red"]);
  await save("product", "shirt", { defaultVariationTerms: ["red", "blue"] });
  expect(await readCatalogDefaultVariationTerms("shirt")).toEqual([]);
  await save("product", "shirt", { defaultVariationTerms: ["red", "large"] });
  await save("product_attribute_term", "red", { published: false });
  expect(await readCatalogDefaultVariationTerms("shirt")).toEqual([]);
  expect(await readCatalogDefaultVariationTerms("missing")).toEqual([]);
}, 45_000);

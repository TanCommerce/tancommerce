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
import { loadCatalogSelection } from "../src/cart-store.ts";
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
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-product-tax-profile-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
}

async function addVariant(id: string, product: string) {
  await commitDocument("product_variant", id, {
    product,
    sku: id.toUpperCase(),
    currency: "USD",
    priceCents: 1200,
    inventory: 2,
    published: true,
  });
}

it("defaults existing catalog products to taxable standard class and hides the fields publicly", async () => {
  await setup();
  await commitDocument("product", "legacy", { title: "Legacy item", published: true });
  await addVariant("legacy-variant", "legacy");

  await expect(loadCatalogSelection("legacy-variant", 1)).resolves.toMatchObject({
    taxProfile: { taxStatus: "taxable", taxClass: "" },
  });
  const publicProduct = await getAs(publicContext(), { collection: "product", id: "legacy" });
  expect(publicProduct?.doc).not.toHaveProperty("taxStatus");
  expect(publicProduct?.doc).not.toHaveProperty("taxClass");
  const publicList = await listAs(publicContext(), { collection: "product" });
  const publicSearch = await searchAs(publicContext(), {
    collection: "product",
    query: "Reduced item",
  });
  expect(JSON.stringify([publicProduct, publicList, publicSearch])).not.toContain("taxStatus");
  expect(JSON.stringify([publicProduct, publicList, publicSearch])).not.toContain("taxClass");
  expect(JSON.stringify([publicProduct, publicList, publicSearch])).not.toContain("reduced-rate");
}, 30_000);

it("loads the current product tax status and class for its variants and validates staff edits", async () => {
  await setup();
  await commitDocument("product", "reduced-item", {
    title: "Reduced item",
    published: true,
    taxStatus: "shipping",
    taxClass: "reduced-rate",
  });
  await addVariant("reduced-variant", "reduced-item");

  await expect(loadCatalogSelection("reduced-variant", 1)).resolves.toMatchObject({
    item: { variantId: "reduced-variant", productId: "reduced-item" },
    taxProfile: { taxStatus: "shipping", taxClass: "reduced-rate" },
  });
  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "reduced-item",
  });
  expect(publicProduct?.doc).not.toHaveProperty("taxStatus");
  expect(publicProduct?.doc).not.toHaveProperty("taxClass");
  const authorizedProduct = await getAs(staffContext(), {
    collection: "product",
    id: "reduced-item",
  });
  expect(authorizedProduct?.doc).toMatchObject({
    taxStatus: "shipping",
    taxClass: "reduced-rate",
  });

  await commitDocument("product", "reduced-item", {
    title: "Reduced item",
    published: true,
    taxStatus: "none",
    taxClass: "reduced-rate",
  });
  await expect(loadCatalogSelection("reduced-variant", 1)).resolves.toMatchObject({
    taxProfile: { taxStatus: "none", taxClass: "reduced-rate" },
  });

  await expect(
    saveAs(publicContext(), {
      collection: "product",
      id: "reduced-item",
      doc: { taxStatus: "none", taxClass: "standard" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  for (const [field, value] of [
    ["taxStatus", "exempt"],
    ["taxClass", "Reduced Rate"],
  ] as const) {
    await expect(
      saveAs(staffContext(), {
        collection: "product",
        id: "reduced-item",
        doc: { [field]: value },
      }),
    ).rejects.toThrow();
  }
}, 30_000);

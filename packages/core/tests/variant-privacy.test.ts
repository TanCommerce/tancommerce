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
  getStorage,
  listAs,
  publicContext,
  searchAs,
  siteReadContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function seed() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-variant-privacy-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product", "draft-parent", { title: "Private parent", published: false });
  await commitDocument("product", "public-parent", {
    title: "Public parent",
    virtual: true,
    soldIndividually: true,
    lowStockAmountOverride: { enabled: true, amount: 5 },
    published: true,
  });
  for (const [id, product, sku, published] of [
    ["published-child", "draft-parent", "PRIVATE-VARIANT-PROBE", true],
    ["public-child", "public-parent", "PUBLIC-VARIANT-PROBE", true],
    ["draft-child", "public-parent", "DRAFT-VARIANT-PROBE", false],
  ] as const) {
    await commitDocument("product_variant", id, {
      product,
      sku,
      currency: "USD",
      priceCents: 1234,
      inventory: 13,
      published,
      ...(id === "public-child"
        ? { virtual: true, lowStockAmountOverrideEnabled: true, lowStockAmount: 3 }
        : null),
    });
  }
}

it("redacts variant fields through generic public get, list and search", async () => {
  await seed();
  const direct = await getAs(publicContext(), {
    collection: "product_variant",
    id: "published-child",
  });
  const publicParent = await getAs(publicContext(), {
    collection: "product",
    id: "public-parent",
  });
  const list = await listAs(publicContext(), { collection: "product_variant" });
  const search = await searchAs(publicContext(), {
    collection: "product_variant",
    query: "PRIVATE-VARIANT-PROBE",
  });
  const raw = JSON.stringify([direct, publicParent, list, search]);
  expect(raw).not.toContain("PRIVATE-VARIANT-PROBE");
  expect(raw).not.toContain("draft-parent");
  expect(raw).not.toContain("priceCents");
  expect(raw).not.toContain("inventory");
  expect(raw).not.toContain('"virtual"');
  expect(raw).not.toContain('"soldIndividually"');
  expect(raw).not.toContain("lowStockAmount");
  expect(raw).not.toContain("lowStockAmountOverride");
  expect(raw).not.toContain("lowStockAmountOverrideEnabled");
  expect(search.items).toEqual([]);
  await expect(
    listAs(publicContext(), {
      collection: "product_variant",
      where: { sku: "PRIVATE-VARIANT-PROBE" },
    }),
  ).rejects.toThrow();
  // The CMS still exposes the published variant's document ID.
  expect(direct?.id).toBe("published-child");
}, 30_000);

it("projects only published variants of public parents and validates cart selections", async () => {
  await seed();
  const catalog = await readCatalog();
  expect(await readCatalogProduct("public-parent")).toEqual(catalog[0]);
  expect(await readCatalogProduct("draft-parent")).toBeNull();
  expect(catalog).toMatchObject([
    {
      id: "public-parent",
      variants: [
        {
          id: "public-child",
          sku: "PUBLIC-VARIANT-PROBE",
          price: { currency: "USD", amount: 1234 },
        },
      ],
    },
  ]);
  expect(JSON.stringify(catalog)).not.toContain("PRIVATE-VARIANT-PROBE");
  expect(JSON.stringify(catalog)).not.toContain("DRAFT-VARIANT-PROBE");
  expect(JSON.stringify(catalog)).not.toContain("lowStockAmount");
  await expect(loadCatalogSelection("public-child", 1)).resolves.toMatchObject({
    item: { productId: "public-parent", unitAmount: 1234 },
    soldIndividually: true,
    requiresShipping: false,
  });
  await expect(loadCatalogSelection("published-child", 1)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(loadCatalogSelection("draft-child", 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
}, 30_000);

it("constrains the variant query to the requested public product", async () => {
  await seed();
  const storage = await getStorage();
  const query = vi.spyOn(storage, "queryDocuments");
  try {
    await readCatalogProduct("public-parent");
    const variants = query.mock.calls
      .map(([input]) => input)
      .filter((input) => input.collections?.includes("product_variant"));
    expect(variants.length).toBeGreaterThan(0);
    for (const input of variants) {
      expect(input.where).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "product", op: "in", value: ["public-parent"] }),
        ]),
      );
    }
  } finally {
    query.mockRestore();
  }
}, 30_000);

it("withdraws catalog and cart access when a variant's parent is unpublished", async () => {
  await seed();
  expect((await readCatalog()).map(({ id }) => id)).toEqual(["public-parent"]);
  await commitDocument("product", "public-parent", { title: "Public parent", published: false });
  expect(await readCatalog()).toEqual([]);
  await expect(loadCatalogSelection("public-child", 1)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const raw = await getAs(publicContext(), { collection: "product_variant", id: "public-child" });
  expect(JSON.stringify(raw)).not.toContain("PUBLIC-VARIANT-PROBE");
  expect(JSON.stringify(raw)).not.toContain("public-parent");
  await commitDocument("product", "public-parent", { title: "Public parent", published: true });
  expect((await readCatalog()).map(({ id }) => id)).toEqual(["public-parent"]);
}, 30_000);

it("preserves authorized staff access to variant fields", async () => {
  await seed();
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
  expect(
    (await getAs(staff, { collection: "product_variant", id: "published-child" }))?.doc,
  ).toMatchObject({
    sku: "PRIVATE-VARIANT-PROBE",
    product: "draft-parent",
    priceCents: 1234,
    inventory: 13,
  });
}, 30_000);

it("does not expose protected fields to a CMS reader scoped to other collections", async () => {
  await seed();
  const scoped = siteReadContext({
    isAuthenticated: true,
    isAdmin: false,
    role: "viewer",
    user: { id: "scoped-reader" },
    permissions: ["content.read"],
    scope: { collections: ["product"] },
  });
  const record = await getAs(scoped, { collection: "product_variant", id: "published-child" });
  expect(JSON.stringify(record)).not.toContain("PRIVATE-VARIANT-PROBE");
  expect(JSON.stringify(record)).not.toContain("draft-parent");
  expect(JSON.stringify(record)).not.toContain("priceCents");
}, 30_000);

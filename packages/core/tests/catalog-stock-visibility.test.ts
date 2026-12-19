import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canReadField, defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import type { Field } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import type { CmsSession } from "@tanstack/cms-core";
import { readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { productCollection } from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import {
  defaultStockDisplaySettings,
  parseStockDisplaySettingsJson,
} from "../src/stock-display-schema.ts";
import { storeStockDisplaySettingsFromRecord } from "../src/stock-display.ts";
import { seedGroupedCatalogFixture } from "./grouped-products-fixtures.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-stock-display-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, title, inventory, extra] of [
    ["available", "Available mug", 12, {}],
    ["low", "Low stock mug", 2, {}],
    ["sold-out", "Sold out mug", 0, {}],
    ["untracked", "Untracked mug", 12, { trackInventory: false }],
    ["variable", "Variable mug", 8, { productType: "variable" }],
    ["all-out-variable", "Empty variable", 0, { productType: "variable" }],
  ] as const) {
    await commitDocument("product", id, {
      title,
      productType: extra.productType ?? "simple",
      published: true,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-sku`,
      currency: "USD",
      priceCents: 1200,
      inventory,
      ...(extra.trackInventory === false ? { trackInventory: false } : null),
      published: true,
    });
  }
  await commitDocument("product_variant", "variable-out", {
    product: "variable",
    sku: "variable-out-sku",
    currency: "USD",
    priceCents: 1300,
    inventory: 0,
    published: true,
  });
  await seedGroupedCatalogFixture();
}

async function saveSettings(settings: Partial<typeof defaultStockDisplaySettings>) {
  await commitDocument("store_settings", "stock-display", {
    key: "stock_display",
    valueJson: JSON.stringify({ ...defaultStockDisplaySettings, ...settings }),
    published: false,
  });
}

async function setVariantInventory(
  id: string,
  product: string,
  inventory: number,
  priceCents = 1200,
) {
  await commitDocument("product_variant", id, {
    product,
    sku: `sku-${id}`,
    currency: "USD",
    priceCents,
    inventory,
    isActive: true,
    published: true,
  });
}

it("uses WooCommerce stock display defaults without exposing untracked quantities", async () => {
  await setup();

  const catalog = await readCatalog();
  expect(catalog.find(({ id }) => id === "available")?.variants[0]).toMatchObject({
    inStock: true,
    stockDisplay: { quantity: 12, low: false },
  });
  expect(catalog.find(({ id }) => id === "low")?.variants[0]).toMatchObject({
    stockDisplay: { quantity: 2, low: false },
  });
  expect(catalog.find(({ id }) => id === "untracked")?.variants[0]).not.toHaveProperty(
    "stockDisplay",
  );
  expect(catalog.find(({ id }) => id === "sold-out")?.variants[0]).not.toHaveProperty(
    "stockDisplay",
  );
  expect(JSON.stringify(catalog)).not.toContain('"inventory"');
}, 30_000);

it("exposes untracked on-backorder availability without stock quantities", async () => {
  await setup();
  await commitDocument("product_variant", "untracked-variant", {
    product: "untracked",
    sku: "untracked-sku",
    currency: "USD",
    priceCents: 1200,
    inventory: 12,
    trackInventory: false,
    stockStatus: "on_backorder",
    published: true,
  });

  const catalog = await readCatalog();
  const untracked = catalog.find(({ id }) => id === "untracked");
  expect(untracked?.variants[0]).toMatchObject({
    inStock: true,
    onBackorder: true,
  });
  expect(untracked?.variants[0]).not.toHaveProperty("stockDisplay");
  expect((await readCatalogProduct("untracked"))?.variants[0]).toMatchObject({
    inStock: true,
    onBackorder: true,
  });
  expect(JSON.stringify(catalog)).not.toContain('"inventory"');
}, 30_000);

it("exposes managed-stock backorder availability without disclosing the merchant policy", async () => {
  await setup();
  await commitDocument("product_variant", "sold-out-variant", {
    product: "sold-out",
    sku: "sold-out-sku",
    currency: "USD",
    priceCents: 1200,
    inventory: 0,
    trackInventory: true,
    backorders: "notify",
    published: true,
  });

  const variant = (await readCatalogProduct("sold-out"))?.variants[0];
  expect(variant).toMatchObject({ inStock: true, onBackorder: true });
  expect(variant).not.toHaveProperty("backorders");
  expect(variant).not.toHaveProperty("inventory");
}, 30_000);

it("resolves a private product backorder default for variants using inheritance", async () => {
  await setup();
  await commitDocument("product", "inherited-policy", {
    title: "Inherited policy mug",
    productType: "variable",
    backorders: "notify",
    published: true,
  });
  await commitDocument("product_variant", "inherited-policy-variant", {
    product: "inherited-policy",
    sku: "inherited-policy-sku",
    currency: "USD",
    priceCents: 1200,
    inventory: 0,
    trackInventory: true,
    published: true,
  });

  const result = await readCatalogProduct("inherited-policy");
  expect(result?.variants).toMatchObject([{ inStock: true, onBackorder: true }]);
  expect(JSON.stringify(result)).not.toMatch(/backorders|notify|inventory/);
  expect(
    (
      await getAs(publicContext(), {
        collection: "product",
        id: "inherited-policy",
        populate: false,
      })
    )?.doc,
  ).not.toHaveProperty("backorders");
  expect(
    (
      await getAs(publicContext(), {
        collection: "product_variant",
        id: "inherited-policy-variant",
        populate: false,
      })
    )?.doc,
  ).not.toHaveProperty("backorders");
}, 30_000);

it("rejects unsupported product backorder defaults", async () => {
  await setup();
  await expect(
    commitDocument("product", "sold-out", {
      title: "Sold out mug",
      backorders: "silently-allow",
      published: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it("keeps product backorder defaults editor-only and out of list columns", async () => {
  const field = productCollection.fields.find(({ name }) => name === "backorders") as
    | Field
    | undefined;
  expect(field).toBeDefined();
  if (!field) {
    throw new Error("Product backorder field is missing.");
  }
  const adminSession: CmsSession = {
    isAuthenticated: true,
    isAdmin: true,
    role: "admin",
    user: { id: "admin" },
    permissions: ["content.read" as const, "content.write" as const],
  };

  expect(canReadField(field, adminSession, null)).toBe(false);
  expect(canReadField(field, adminSession, { backorders: "notify" })).toBe(true);
}, 30_000);

it("does not label positive stock as backordered when it is below the out-of-stock threshold", async () => {
  await setup();
  await commitDocument("store_settings", "stock-alerts", {
    key: "stock_alerts",
    valueJson: JSON.stringify({
      enabled: false,
      lowStockThreshold: 2,
      noStockEnabled: false,
      outOfStockThreshold: 5,
      recipients: [],
    }),
    published: false,
  });
  await commitDocument("product_variant", "low-stock-backorder-variant", {
    product: "low",
    sku: "low-stock-backorder-sku",
    currency: "USD",
    priceCents: 1200,
    inventory: 2,
    trackInventory: true,
    backorders: "notify",
    published: true,
  });

  const variant = (await readCatalogProduct("low"))?.variants.find(
    ({ id }) => id === "low-stock-backorder-variant",
  );
  expect(variant).toMatchObject({ inStock: true });
  expect(variant).not.toHaveProperty("onBackorder");
}, 30_000);

it("uses tracked quantity when a variant also has a manual on-backorder status", async () => {
  await setup();
  await commitDocument("product_variant", "available-variant", {
    product: "available",
    sku: "available-sku",
    currency: "USD",
    priceCents: 1200,
    inventory: 0,
    trackInventory: true,
    stockStatus: "on_backorder",
    published: true,
  });

  const available = (await readCatalog()).find(({ id }) => id === "available");
  expect(available?.variants[0]).toMatchObject({
    inStock: false,
  });
  expect(available?.variants[0]).not.toHaveProperty("onBackorder");
}, 30_000);

it("shows quantities only at or below the configured low-stock threshold", async () => {
  await setup();
  await saveSettings({ stockDisplayFormat: "low_amount", lowStockThreshold: 2 });

  const catalog = await readCatalog();
  expect(catalog.find(({ id }) => id === "low")?.variants[0]).toMatchObject({
    stockDisplay: { quantity: 2, low: true },
  });
  expect(catalog.find(({ id }) => id === "available")?.variants[0]).not.toHaveProperty(
    "stockDisplay",
  );
  expect(catalog.find(({ id }) => id === "sold-out")?.variants[0]).not.toHaveProperty(
    "stockDisplay",
  );
}, 30_000);

it("hides out-of-stock products from catalog, search, and grouped listings while keeping direct links", async () => {
  await setup();
  await saveSettings({ hideOutOfStock: true, stockDisplayFormat: "no_amount" });
  await setVariantInventory("second-active-a", "second", 0);
  await setVariantInventory("second-active-b", "second", 0, 1300);
  await setVariantInventory("first-active", "first", 0, 1100);
  await setVariantInventory("legacy-active", "legacy-simple", 0);

  const catalog = await readCatalog();
  const ids = catalog.map(({ id }) => id);
  expect(ids).not.toContain("sold-out");
  expect(ids).not.toContain("all-out-variable");
  expect(ids).not.toContain("group");
  expect(ids).toContain("variable");
  expect((await readCatalog({ search: "sold out" })).map(({ id }) => id)).toEqual([]);
  expect(await readCatalogProduct("sold-out")).toMatchObject({
    id: "sold-out",
    variants: [{ inStock: false }],
  });
  const variable = await readCatalogProduct("variable");
  expect(variable?.variants.some(({ inStock }) => inStock)).toBe(true);
  expect(variable?.variants.some(({ inStock }) => !inStock)).toBe(true);
  expect(JSON.stringify(await readCatalogProduct("sold-out"))).not.toContain("stockDisplay");
}, 30_000);

it("keeps grouped parents visible while at least one published simple child is in stock", async () => {
  await setup();
  await saveSettings({ hideOutOfStock: true });
  await setVariantInventory("second-active-a", "second", 0);
  await setVariantInventory("second-active-b", "second", 0, 1300);
  await setVariantInventory("legacy-active", "legacy-simple", 0);

  expect((await readCatalog()).map(({ id }) => id)).toContain("group");
}, 30_000);

it("rejects malformed persisted stock settings instead of guessing a storefront policy", async () => {
  await setup();
  expect(() =>
    storeStockDisplaySettingsFromRecord({
      doc: {
        key: "stock_display",
        valueJson: JSON.stringify({ ...defaultStockDisplaySettings, stockDisplayFormat: "secret" }),
        _revision: 1,
      },
      deletedAt: null,
    }),
  ).toThrowError(expect.objectContaining({ code: "CONFLICT" }));
  expect(parseStockDisplaySettingsJson("{broken")).toBeNull();
  expect(parseStockDisplaySettingsJson(JSON.stringify({ unexpected: true }))).toBeNull();
}, 30_000);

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
import { browseCatalog, readCatalog, readCatalogProduct } from "../src/catalog.ts";
import {
  productCategoryCollection,
  productCollection,
  productTagCollection,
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

async function setupStaff() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-external-product-"));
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
      permissions: ["content.read", "content.write", "content.publish", "review.decide"],
    },
  });
  return staff;
}

it("allows staff to publish an external product with a valid HTTPS destination", async () => {
  const staff = await setupStaff();
  const result = await saveAs(staff, {
    collection: "product",
    id: "external-mug",
    doc: {
      title: "External mug",
      productType: "external",
      externalUrl: "https://seller.example/mug",
      published: true,
    },
    publish: true,
  });
  expect(result.doc).toMatchObject({
    title: "External mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    published: true,
  });
}, 30_000);

it("rejects a script URL when staff publish an external product", async () => {
  const staff = await setupStaff();
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "unsafe",
      doc: {
        title: "Unsafe",
        productType: "external",
        externalUrl: "javascript:alert(1)",
        published: true,
      },
      publish: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it("rejects publication of an external product with no destination", async () => {
  const staff = await setupStaff();
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "missing-url",
      doc: { title: "Missing URL", productType: "external", published: true },
      publish: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it("rejects an HTTP destination without an absolute authority", async () => {
  const staff = await setupStaff();
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "relative-url",
      doc: {
        title: "Relative URL",
        productType: "external",
        externalUrl: "http:example.com",
        published: true,
      },
      publish: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it.each([
  "https://user:pass@example.com/product",
  "/relative/product",
  "data:text/html,example",
  "file:///tmp/product",
  String.raw`https://example.com\@evil.example/`,
])(
  "rejects the unsafe published destination %s",
  async (externalUrl) => {
    const staff = await setupStaff();
    await expect(
      saveAs(staff, {
        collection: "product",
        id: "unsafe-url",
        doc: { title: "Unsafe URL", productType: "external", externalUrl, published: true },
        publish: true,
      }),
    ).rejects.toThrow();
  },
  30_000,
);

it("allows an incomplete external product to remain a draft", async () => {
  const staff = await setupStaff();
  const result = await saveAs(staff, {
    collection: "product",
    id: "draft-external",
    doc: { title: "Draft external", productType: "external", published: false },
  });
  expect(result.doc).toMatchObject({ productType: "external", published: false });
}, 30_000);

it("allows a published HTTP destination without credentials", async () => {
  const staff = await setupStaff();
  const result = await saveAs(staff, {
    collection: "product",
    id: "http-product",
    doc: {
      title: "HTTP product",
      productType: "external",
      externalUrl: "http://seller.example/item",
      published: true,
    },
    publish: true,
  });
  expect(result.doc.externalUrl).toBe("http://seller.example/item");
}, 30_000);

it("preserves a merchant's external label and paired display price", async () => {
  const staff = await setupStaff();
  const result = await saveAs(staff, {
    collection: "product",
    id: "priced-external",
    doc: {
      title: "Priced external",
      productType: "external",
      externalUrl: "https://seller.example/item",
      externalButtonText: "Buy elsewhere",
      externalPriceEnabled: true,
      externalPriceCents: 1250,
      externalCurrency: "USD",
      published: true,
    },
    publish: true,
  });
  expect(result.doc).toMatchObject({
    externalButtonText: "Buy elsewhere",
    externalPriceEnabled: true,
    externalPriceCents: 1250,
    externalCurrency: "USD",
  });
}, 30_000);

it("rejects an enabled external display price without a currency", async () => {
  const staff = await setupStaff();
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "no-currency",
      doc: {
        title: "No currency",
        productType: "external",
        externalUrl: "https://seller.example/item",
        externalPriceEnabled: true,
        externalPriceCents: 1250,
        externalCurrency: "",
        published: true,
      },
      publish: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  "rejects invalid enabled display price amount %s",
  async (externalPriceCents) => {
    const staff = await setupStaff();
    await expect(
      saveAs(staff, {
        collection: "product",
        id: "invalid-price",
        doc: {
          title: "Invalid price",
          productType: "external",
          externalUrl: "https://seller.example/item",
          externalPriceEnabled: true,
          externalPriceCents,
          externalCurrency: "USD",
          published: true,
        },
        publish: true,
      }),
    ).rejects.toThrow();
  },
  30_000,
);

it("publishes a complete external draft through the CMS save flow", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "ready-draft",
    doc: {
      title: "Ready draft",
      productType: "external",
      externalUrl: "https://seller.example/item",
      published: false,
    },
  });
  await saveAs(staff, {
    collection: "product",
    id: "ready-draft",
    doc: { published: true },
    publish: true,
  });
  expect(await getAs(publicContext(), { collection: "product", id: "ready-draft" })).not.toBeNull();
}, 30_000);

it("does not publish an incomplete external draft through the CMS save flow", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "unfinished",
    doc: { title: "Unfinished", productType: "external", published: false },
  });
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "unfinished",
      doc: { published: true },
      publish: true,
    }),
  ).rejects.toThrow();
  expect(await getAs(publicContext(), { collection: "product", id: "unfinished" })).toBeNull();
}, 30_000);

it("denies anonymous external-product authoring", async () => {
  await setupStaff();
  await expect(
    saveAs(publicContext(), {
      collection: "product",
      id: "forged-external",
      doc: {
        title: "Forged",
        productType: "external",
        externalUrl: "https://seller.example/item",
        published: true,
      },
      publish: true,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
}, 30_000);

it("does not expose the raw external destination through generic public reads", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "public-external",
    doc: {
      title: "Public external",
      productType: "external",
      externalUrl: "https://seller.example/private-token",
      published: true,
    },
    publish: true,
  });
  const direct = await getAs(publicContext(), { collection: "product", id: "public-external" });
  const list = await listAs(publicContext(), { collection: "product" });
  const search = await searchAs(publicContext(), {
    collection: "product",
    query: "Public external",
  });
  expect(JSON.stringify([direct, list, search])).not.toContain("private-token");
  await expect(
    listAs(publicContext(), {
      collection: "product",
      where: { externalUrl: "https://seller.example/private-token" },
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
}, 30_000);

it("allows an explicitly enabled zero display price", async () => {
  const staff = await setupStaff();
  const result = await saveAs(staff, {
    collection: "product",
    id: "zero-price",
    doc: {
      title: "Zero price",
      productType: "external",
      externalUrl: "https://seller.example/item",
      externalPriceEnabled: true,
      externalPriceCents: 0,
      externalCurrency: "USD",
      published: true,
    },
    publish: true,
  });
  expect(result.doc).toMatchObject({
    externalPriceEnabled: true,
    externalPriceCents: 0,
    externalCurrency: "USD",
  });
}, 30_000);

it("lists a published external product without a local variant", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "external-catalog",
    doc: {
      title: "External catalog item",
      productType: "external",
      externalUrl: "https://seller.example/item",
      published: true,
    },
    publish: true,
  });
  const catalog = await readCatalog();
  expect(catalog).toContainEqual(
    expect.objectContaining({
      id: "external-catalog",
      variants: [],
      external: expect.objectContaining({
        url: "https://seller.example/item",
        label: "Visit product",
      }),
    }),
  );
}, 30_000);

it("never projects retained local variants for an external product", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "external-with-variant",
    doc: {
      title: "External",
      productType: "external",
      externalUrl: "https://seller.example/item",
      published: true,
    },
    publish: true,
  });
  await commitDocument("product_variant", "old-variant", {
    product: "external-with-variant",
    sku: "OLD",
    currency: "USD",
    priceCents: 1200,
    inventory: 4,
    published: true,
  });
  const [item] = await readCatalog();
  expect(item).toMatchObject({
    id: "external-with-variant",
    variants: [],
    external: { url: "https://seller.example/item" },
  });
}, 30_000);

it("hides an unsafe legacy destination while retaining its published content", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-external-legacy-"));
  const legacyProduct = {
    ...productCollection,
    fields: productCollection.fields.map((field) =>
      field.name === "externalUrl" ? { ...field, validate: undefined } : field,
    ),
  };
  defineCms(
    defineCmsDefinition({
      collections: [
        productCategoryCollection,
        productTagCollection,
        legacyProduct,
        productVariantCollection,
      ],
    }),
    {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
    },
  );
  await commitDocument("product", "unsafe-legacy", {
    title: "Legacy external",
    productType: "external",
    externalUrl: "javascript:alert(1)",
    published: true,
  });
  await commitDocument("product_variant", "legacy-variant", {
    product: "unsafe-legacy",
    sku: "LEGACY",
    currency: "USD",
    priceCents: 100,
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
  const catalog = await readCatalog();
  expect(catalog).toContainEqual(
    expect.objectContaining({
      id: "unsafe-legacy",
      variants: [],
      external: { url: null, label: "Visit product" },
    }),
  );
  const direct = await getAs(publicContext(), { collection: "product", id: "unsafe-legacy" });
  const list = await listAs(publicContext(), { collection: "product", populate: true });
  const search = await searchAs(publicContext(), { collection: "product", query: "Legacy" });
  const populatedVariant = await getAs(publicContext(), {
    collection: "product_variant",
    id: "legacy-variant",
    populate: true,
  });
  expect(JSON.stringify([catalog, direct, list, search, populatedVariant])).not.toContain(
    "javascript:",
  );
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
  await saveAs(staff, {
    collection: "product",
    id: "unsafe-legacy",
    doc: { externalUrl: "https://seller.example/repaired" },
    publish: true,
  });
  expect((await readCatalog())[0]?.external?.url).toBe("https://seller.example/repaired");
}, 30_000);

it("filters and pages a published external item with its optional display price", async () => {
  const staff = await setupStaff();
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_tag", "ceramic", { name: "Ceramic", published: true });
  await saveAs(staff, {
    collection: "product",
    id: "priced-item",
    doc: {
      title: "Blue mug",
      description: "Handmade",
      productType: "external",
      externalUrl: "https://seller.example/item",
      externalButtonText: "Buy elsewhere",
      externalPriceEnabled: true,
      externalPriceCents: 1250,
      externalCurrency: "USD",
      categories: ["cups"],
      tags: ["ceramic"],
      published: true,
    },
    publish: true,
  });
  const page = await browseCatalog({
    search: "mug",
    categoryId: "cups",
    tagId: "ceramic",
    page: 1,
    pageSize: 10,
    order: "title-asc",
  });
  expect(page.total).toBe(1);
  expect(page.items).toEqual([
    expect.objectContaining({
      id: "priced-item",
      variants: [],
      external: {
        url: "https://seller.example/item",
        label: "Buy elsewhere",
        price: { currency: "USD", amount: 1250 },
      },
    }),
  ]);
}, 30_000);

it("does not invent a display price when it is disabled", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "unpriced",
    doc: {
      title: "Unpriced",
      productType: "external",
      externalUrl: "https://seller.example/item",
      published: true,
    },
    publish: true,
  });
  const [item] = await readCatalog();
  expect(item?.external).toEqual({ url: "https://seller.example/item", label: "Visit product" });
}, 30_000);

it("does not project a draft external product or its destination", async () => {
  const staff = await setupStaff();
  await saveAs(staff, {
    collection: "product",
    id: "private-external",
    doc: {
      title: "Private external",
      productType: "external",
      externalUrl: "https://seller.example/private",
      published: false,
    },
  });
  const catalog = await readCatalog();
  expect(catalog).toEqual([]);
  expect(
    await getAs(publicContext(), { collection: "product", id: "private-external" }),
  ).toBeNull();
}, 30_000);

it("publishes external sale prices only within the store-local window", async () => {
  const staff = await setupStaff();
  const doc = {
    title: "Sale mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    externalPriceEnabled: true,
    externalPriceCents: 1250,
    externalCurrency: "USD",
    externalSalePriceEnabled: true,
    externalSalePriceCents: "900",
    externalSaleStartsOn: "2000-01-01",
    externalSaleEndsOn: "2099-12-31",
    published: true,
  };
  await saveAs(staff, { collection: "product", id: "sale", doc, publish: true });
  expect((await readCatalogProduct("sale"))?.external).toMatchObject({
    price: { currency: "USD", amount: 900 },
    regularPrice: { currency: "USD", amount: 1250 },
    onSale: true,
    saleDates: { start: "2000-01-01T00:00:00+00:00", end: "2099-12-31T23:59:59+00:00" },
  });
  await saveAs(staff, {
    collection: "product",
    id: "expired",
    doc: { ...doc, externalSaleEndsOn: "2001-01-01" },
    publish: true,
  });
  const expired = (await readCatalogProduct("expired"))?.external;
  expect(expired?.price).toEqual({ currency: "USD", amount: 1250 });
  expect(expired?.onSale).toBeUndefined();
  for (const invalid of [
    { externalSalePriceCents: "1250" },
    { externalSalePriceCents: "-1" },
    { externalSaleStartsOn: "2099-12-31", externalSaleEndsOn: "2000-01-01" },
  ]) {
    await expect(
      saveAs(staff, {
        collection: "product",
        id: "invalid",
        doc: { ...doc, ...invalid },
        publish: true,
      }),
    ).rejects.toThrow();
  }
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "sale",
      doc: { externalPriceCents: 800 },
      publish: true,
    }),
  ).rejects.toThrow();
}, 45_000);

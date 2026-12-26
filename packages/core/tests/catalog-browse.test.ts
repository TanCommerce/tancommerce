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
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { browseCatalog, readCatalog, readCatalogProduct } from "../src/catalog.ts";
import {
  productCollection,
  productVariantCollection,
  reviewCollection,
} from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
function commitReview(
  id: string,
  product: string,
  rating: number,
  status: "approved" | "pending" | "rejected" = "approved",
) {
  return commitDocument("review", id, {
    product,
    title: `Private title ${id}`,
    body: `Private review body ${id}`,
    rating,
    status,
    published: status === "approved",
  });
}

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("sorts the published catalog with deterministic ties and paginates after filters", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-browse-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "hidden", { name: "Hidden", published: false });
  for (const [id, title, published, categories] of [
    ["z-mug", "Mug", true, ["cups"]],
    ["a-mug", "mug", true, ["cups"]],
    ["plate", "Plate", true, []],
    ["draft", "A secret", false, ["cups"]],
  ] as const) {
    await commitDocument("product", id, { title, categories, published });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }
  const options = { page: 1, pageSize: 2, order: "title-asc" } as const;
  const first = await browseCatalog(options);
  expect(first.items.map(({ id }) => id)).toEqual(["a-mug", "z-mug"]);
  expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2, pageCount: 2 });
  expect((await browseCatalog({ ...options, page: 2 })).items.map(({ id }) => id)).toEqual([
    "plate",
  ]);
  expect(
    (await browseCatalog({ ...options, order: "title-desc" })).items.map(({ id }) => id),
  ).toEqual(["plate", "a-mug"]);
  expect(
    (
      await browseCatalog({ ...options, categoryId: "cups", search: "mug", pageSize: 1, page: 2 })
    ).items.map(({ id }) => id),
  ).toEqual(["z-mug"]);
  expect(await browseCatalog({ ...options, categoryId: "hidden" })).toMatchObject({
    items: [],
    total: 0,
    pageCount: 0,
  });
  expect(await browseCatalog({ ...options, page: 999 })).toMatchObject({
    items: [],
    total: 3,
    pageCount: 2,
  });
}, 30_000);

it("uses private CMS menu order for default catalog sorting and validates staff edits", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-menu-order-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, title, menuOrder] of [
    ["zulu", "Zulu", -10],
    ["defaulted", "Beta", undefined],
    ["later", "Alpha", 4],
    ["first", "Alpha", 4],
  ] as const) {
    await commitDocument("product", id, {
      title,
      ...(id === "zulu" ? { mpn: "00001002" } : null),
      ...(id === "defaulted" ? { mpn: "PARENT-ONLY" } : null),
      ...(menuOrder === undefined ? null : { menuOrder }),
      published: true,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      ...(id === "zulu" ? { mpn: "00002003" } : null),
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }

  expect((await browseCatalog({ page: 1, pageSize: 10 })).items.map(({ id }) => id)).toEqual([
    "zulu",
    "defaulted",
    "first",
    "later",
  ]);
  expect(
    (await browseCatalog({ page: 1, pageSize: 2, order: "menu-order" })).items.map(({ id }) => id),
  ).toEqual(["zulu", "defaulted"]);
  const publicProducts = await listAs(publicContext(), {
    collection: "product",
    populate: false,
  });
  const publicVariants = await listAs(publicContext(), {
    collection: "product_variant",
    populate: false,
  });
  expect(publicProducts.items.every(({ doc }) => !("menuOrder" in doc))).toBe(true);
  expect(publicProducts.items.every(({ doc }) => !("costCents" in doc))).toBe(true);
  expect(publicProducts.items.find(({ id }) => id === "zulu")?.doc.mpn).toBe("00001002");
  expect((await readCatalog()).find(({ id }) => id === "zulu")?.mpn).toBe("00001002");
  await expect(readCatalogProduct("zulu")).resolves.toMatchObject({ mpn: "00001002" });
  expect(publicVariants.items.every(({ doc }) => !("costCents" in doc))).toBe(true);
  expect(publicVariants.items.every(({ doc }) => !("costOverrideEnabled" in doc))).toBe(true);
  expect(publicVariants.items.find(({ id }) => id === "zulu-variant")?.doc.mpn).toBe("00002003");
  expect((await browseCatalog({ page: 1, pageSize: 10 })).items[0]).not.toHaveProperty("menuOrder");
  expect((await browseCatalog({ page: 1, pageSize: 10 })).items[0]).not.toHaveProperty("costCents");
  await expect(readCatalogProduct("zulu")).resolves.toMatchObject({
    mpn: "00001002",
    variants: [{ mpn: "00002003" }],
  });
  const parentOnly = await readCatalogProduct("defaulted");
  expect(parentOnly?.mpn).toBe("PARENT-ONLY");
  expect(parentOnly?.variants[0]).not.toHaveProperty("mpn");

  const field = productCollection.fields.find((entry) => entry.name === "menuOrder");
  expect(field).toMatchObject({
    defaultValue: 0,
    access: { read: expect.anything() },
  });
  expect(productCollection.fields.find((entry) => entry.name === "costCents")).toMatchObject({
    defaultValue: 0,
    access: { read: ["admin", "editor"] },
  });
  expect(productCollection.fields.find((entry) => entry.name === "mpn")).toMatchObject({
    type: "text",
    defaultValue: "",
  });
  expect(productVariantCollection.fields.find((entry) => entry.name === "costCents")).toMatchObject(
    {
      defaultValue: 0,
      showWhen: { field: "costOverrideEnabled", equals: true },
      access: { read: ["admin", "editor"] },
    },
  );
  expect(productVariantCollection.fields.find((entry) => entry.name === "mpn")).toMatchObject({
    type: "text",
    defaultValue: "",
  });
  expect(
    productVariantCollection.fields.find((entry) => entry.name === "costOverrideEnabled"),
  ).toMatchObject({ defaultValue: false, access: { read: ["admin", "editor"] } });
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
      collection: "product",
      id: "first",
      doc: { menuOrder: -20 },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "first",
      doc: { menuOrder: 1.5 },
      publish: true,
    }),
  ).rejects.toThrow("Invalid product document");
  await expect(
    saveAs(staff, {
      collection: "product",
      id: "first",
      doc: { costCents: 1.5 },
      publish: true,
    }),
  ).rejects.toThrow("Invalid product document");
  await saveAs(staff, {
    collection: "product",
    id: "first",
    doc: { menuOrder: -20 },
    publish: true,
  });
  expect((await browseCatalog({ page: 1, pageSize: 10 })).items[0]?.id).toBe("first");
}, 30_000);

it("orders filtered products by their lowest published variant price before pagination", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-price-order-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "plates", { name: "Plates", published: true });
  for (const [id, title, price, categories] of [
    ["single", "Single cup", 1000, ["cups"]],
    ["single-duplicate", "Single duplicate cup", 1000, ["cups"]],
    ["variable", "Variable cup", 1200, ["cups"]],
    ["expensive", "Expensive cup", 1800, ["cups"]],
    ["plate", "Low priced plate", 500, ["plates"]],
  ] as const) {
    await commitDocument("product", id, {
      title,
      categories,
      productType: id === "variable" ? "variable" : "simple",
      published: true,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-one`,
      currency: "USD",
      priceCents: price,
      inventory: 1,
      published: true,
    });
  }
  await commitDocument("product", "unpriced", {
    title: "Unpriced affiliate",
    productType: "external",
    externalUrl: "https://merchant.example/product",
    categories: ["cups"],
    published: true,
  });
  await commitDocument("product_variant", "variable-low-variant", {
    product: "variable",
    sku: "variable-low",
    currency: "USD",
    priceCents: 700,
    inventory: 1,
    published: true,
  });

  expect(await readCatalog()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "single", productType: "simple" }),
      expect.objectContaining({ id: "variable", productType: "variable" }),
      expect.objectContaining({ id: "unpriced", productType: "external" }),
    ]),
  );

  const options = {
    page: 1,
    pageSize: 2,
    order: "price-asc",
    categoryId: "cups",
  } as const;
  expect((await browseCatalog(options)).items.map(({ id }) => id)).toEqual(["variable", "single"]);
  expect((await browseCatalog({ ...options, page: 2 })).items.map(({ id }) => id)).toEqual([
    "single-duplicate",
    "expensive",
  ]);
  expect((await browseCatalog({ ...options, page: 3 })).items.map(({ id }) => id)).toEqual([
    "unpriced",
  ]);
  const descending = { ...options, order: "price-desc" as const };
  expect((await browseCatalog(descending)).items.map(({ id }) => id)).toEqual([
    "expensive",
    "variable",
  ]);
  expect((await browseCatalog({ ...descending, page: 2 })).items.map(({ id }) => id)).toEqual([
    "single-duplicate",
    "single",
  ]);
  expect((await browseCatalog({ ...descending, page: 3 })).items.map(({ id }) => id)).toEqual([
    "unpriced",
  ]);
}, 30_000);

it("rejects price ordering when the published catalog spans currencies", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-price-currencies-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_category", "usd-only", { name: "USD", published: true });
  await commitDocument("product_category", "eur-only", { name: "EUR", published: true });
  for (const [id, currency, priceCents] of [
    ["usd", "USD", 1000],
    ["eur", "EUR", 900],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      categories: [id === "usd" ? "usd-only" : "eur-only"],
      published: true,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency,
      priceCents,
      inventory: 1,
      published: true,
    });
  }

  for (const order of ["price-asc", "price-desc"] as const) {
    await expect(browseCatalog({ page: 1, pageSize: 10, order })).rejects.toMatchObject({
      name: "CatalogPriceOrderingUnsupportedError",
      code: "CATALOG_PRICE_ORDERING_UNSUPPORTED",
      message: expect.stringMatching(/currency/i),
    });
  }
  expect(
    await browseCatalog({
      page: 1,
      pageSize: 10,
      order: "price-asc",
      categoryId: "usd-only",
    }),
  ).toMatchObject({ items: [expect.objectContaining({ id: "usd" })], total: 1 });
}, 30_000);

it("orders products by approved public rating aggregates without exposing review details", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-ratings-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const id of ["10", "2", "3", "9", "zeta", "alpha", "unrated", "hidden"]) {
    await commitDocument("product", id, {
      title: `Product ${id}`,
      catalogVisibility: id === "hidden" ? "hidden" : "visible",
      published: true,
    });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }
  await commitReview("10-three", "10", 3);
  await commitReview("10-five", "10", 5);
  await commitReview("2-four", "2", 4);
  await commitReview("2-pending-five", "2", 5, "pending");
  await commitReview("3-four", "3", 4);
  await commitReview("9-five", "9", 5);
  await commitReview("9-rejected-one", "9", 1, "rejected");
  await commitReview("zeta-four", "zeta", 4);
  await commitReview("alpha-four", "alpha", 4);
  await expect(commitReview("unrated-invalid", "unrated", 6)).rejects.toThrow(
    "Choose a whole-number rating from 1 to 5.",
  );
  await commitReview("hidden-five", "hidden", 5);

  const results = await browseCatalog({ page: 1, pageSize: 10, order: "rating" });
  expect(results.items.map(({ id }) => id)).toEqual([
    "9",
    "10",
    "3",
    "2",
    "zeta",
    "alpha",
    "unrated",
  ]);
  expect(results.items.map(({ id, ratingSummary }) => [id, ratingSummary])).toEqual([
    ["9", { averageRating: 5, count: 1 }],
    ["10", { averageRating: 4, count: 2 }],
    ["3", { averageRating: 4, count: 1 }],
    ["2", { averageRating: 4, count: 1 }],
    ["zeta", { averageRating: 4, count: 1 }],
    ["alpha", { averageRating: 4, count: 1 }],
    ["unrated", undefined],
  ]);
  for (const product of results.items) {
    expect(product).not.toHaveProperty("body");
    expect(product).not.toHaveProperty("reviews");
    expect(JSON.stringify(product)).not.toContain("Private review");
  }
  expect(results.items.some(({ id }) => id === "hidden")).toBe(false);
  expect(
    (await browseCatalog({ page: 1, pageSize: 1, order: "title-asc" })).items[0],
  ).toMatchObject({ id: "10", ratingSummary: { averageRating: 4, count: 2 } });
  await expect(readCatalogProduct("10")).resolves.toMatchObject({
    id: "10",
    ratingSummary: { averageRating: 4, count: 2 },
  });
  const detail = await readCatalogProduct("10");
  expect(detail).not.toHaveProperty("body");
  expect(JSON.stringify(detail)).not.toContain("Private review");
  await expect(readCatalogProduct("draft")).resolves.toBeNull();

  const reviewFields = new Map(reviewCollection.fields.map(({ name, access }) => [name, access]));
  for (const field of ["product", "title", "body", "rating", "status"] as const) {
    expect(reviewFields.get(field)).toHaveProperty("read");
  }
  const publicReview = await getAs(publicContext(), {
    collection: "review",
    id: "10-three",
    populate: false,
  });
  expect(publicReview).toMatchObject({ id: "10-three", doc: { published: true } });
  for (const field of ["product", "title", "body", "rating", "status"] as const) {
    expect(publicReview?.doc).not.toHaveProperty(field);
  }
  const trustedReview = await getAs(
    systemContext("Verify stored review fixture", { mode: "live" }),
    {
      collection: "review",
      id: "10-three",
      populate: false,
    },
  );
  expect(trustedReview?.doc).toMatchObject({
    title: "Private title 10-three",
    body: "Private review body 10-three",
  });
}, 30_000);

it("orders active sale, external display, and grouped child prices by the storefront price range", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-price-product-types-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product", "sale", {
    title: "Sale cup",
    categories: ["cups"],
    published: true,
  });
  await commitDocument("product_variant", "sale-variant", {
    product: "sale",
    sku: "sale-cup",
    currency: "USD",
    priceCents: 1000,
    salePriceEnabled: true,
    salePriceCents: "800",
    inventory: 1,
    published: true,
  });
  await commitDocument("product", "regular", {
    title: "Regular cup",
    categories: ["cups"],
    published: true,
  });
  await commitDocument("product_variant", "regular-variant", {
    product: "regular",
    sku: "regular-cup",
    currency: "USD",
    priceCents: 900,
    inventory: 1,
    published: true,
  });
  await commitDocument("product", "external", {
    title: "External cup",
    productType: "external",
    externalUrl: "https://merchant.example/cup",
    externalPriceEnabled: true,
    externalPriceCents: 850,
    externalCurrency: "USD",
    categories: ["cups"],
    published: true,
  });
  await commitDocument("product", "group-child-low", {
    title: "Low priced grouped child",
    published: true,
  });
  await commitDocument("product_variant", "group-child-low-variant", {
    product: "group-child-low",
    sku: "group-child-low",
    currency: "USD",
    priceCents: 700,
    inventory: 1,
    published: true,
  });
  await commitDocument("product", "group-child-high", {
    title: "High priced grouped child",
    published: true,
  });
  await commitDocument("product_variant", "group-child-high-variant", {
    product: "group-child-high",
    sku: "group-child-high",
    currency: "USD",
    priceCents: 2100,
    inventory: 1,
    published: true,
  });
  await commitDocument("product", "group", {
    title: "Grouped cups",
    productType: "grouped",
    groupedProducts: ["group-child-low", "group-child-high"],
    categories: ["cups"],
    published: true,
  });

  const options = { page: 1, pageSize: 10, categoryId: "cups" };
  expect(
    (await browseCatalog({ ...options, order: "price-asc" })).items.map(({ id }) => id),
  ).toEqual(["group", "sale", "external", "regular"]);
  expect(
    (await browseCatalog({ ...options, order: "price-desc" })).items.map(({ id }) => id),
  ).toEqual(["group", "regular", "external", "sale"]);
}, 30_000);

it("rejects invalid page, page size and ordering rather than expanding the result set", async () => {
  for (const page of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await expect(browseCatalog({ page, pageSize: 2, order: "title-asc" })).rejects.toThrow();
  }
  for (const pageSize of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await expect(browseCatalog({ page: 1, pageSize, order: "title-asc" })).rejects.toThrow();
  }
  // @ts-expect-error Exercise runtime validation for JavaScript callers.
  const invalidOrder = browseCatalog({ page: 1, pageSize: 2, order: "unknown" });
  await expect(invalidOrder).rejects.toThrow();
});

it("orders published products by catalog date before pagination and puts undated products last", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-date-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, catalogDate, published] of [
    ["old", "2024-01-01T00:00:00Z", true],
    ["2", "2025-01-01T01:00:00+01:00", true],
    ["10", "2025-01-01T00:00:00Z", true],
    ["undated", "", true],
    ["draft", "2026-01-01T00:00:00Z", false],
  ] as const) {
    await commitDocument("product", id, { title: id, catalogDate, published });
    if (id === "undated") {
      await commitDocument("product", id, { title: id, catalogDate: "", published });
    }
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }
  const order = "date-desc" as const;
  const first = await browseCatalog({ page: 1, pageSize: 2, order });
  const second = await browseCatalog({ page: 2, pageSize: 2, order });
  expect(first.items.map(({ id }) => id)).toEqual(["10", "2"]);
  expect(second.items.map(({ id }) => id)).toEqual(["old", "undated"]);
  expect(first.total).toBe(4);
});

it("records a date on product creation, preserves it on edits and rejects invalid dates", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-date-create-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  const before = Date.now();
  await commitDocument("product", "new", { title: "New", published: true });
  const context = systemContext("Inspect catalog date in test", { mode: "live" });
  const created = await getAs(context, { collection: "product", id: "new", populate: false });
  const date = created?.doc.catalogDate;
  expect(typeof date).toBe("string");
  expect(Date.parse(String(date))).toBeGreaterThanOrEqual(before);
  await saveAs(context, {
    collection: "product",
    id: "new",
    doc: { title: "Edited" },
    publish: true,
  });
  const edited = await getAs(context, { collection: "product", id: "new", populate: false });
  expect(edited?.doc.catalogDate).toBe(date);
  await expect(
    commitDocument("product", "bad", {
      title: "Bad",
      published: true,
      catalogDate: "yesterday",
    }),
  ).rejects.toThrow();
});

it("uses numeric order for decimal CMS IDs and a stable lexical order for opaque IDs", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-id-order-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const id of ["10", "2", "9007199254740993", "9007199254740992", "opaque-z", "opaque-a"]) {
    await commitDocument("product", id, { title: "Same title", published: true });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: `${id}-SKU`,
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      published: true,
    });
  }

  const result = await browseCatalog({ page: 1, pageSize: 10, order: "title-asc" });
  expect(result.items.map(({ id }) => id)).toEqual([
    "2",
    "10",
    "9007199254740992",
    "9007199254740993",
    "opaque-a",
    "opaque-z",
  ]);
  expect(
    (await browseCatalog({ page: 1, pageSize: 10, order: "price-desc" })).items.map(({ id }) => id),
  ).toEqual(["9007199254740993", "9007199254740992", "10", "2", "opaque-z", "opaque-a"]);
});

it("filters public products by price, availability and approved rating before pagination", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-filters-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, published, visibility] of [
    ["a", true, "visible"],
    ["b", true, "visible"],
    ["c", true, "visible"],
    ["hidden", true, "hidden"],
    ["draft", false, "visible"],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      published,
      catalogVisibility: visibility,
      backorders: id === "c" ? "notify" : "no",
    });
  }
  for (const [id, product, currency, priceCents, inventory] of [
    ["a-low", "a", "USD", 100, 1],
    ["a-high", "a", "USD", 900, 1],
    ["b", "b", "USD", 500, 0],
    ["c", "c", "EUR", 500, 0],
    ["hidden", "hidden", "USD", 500, 1],
    ["draft", "draft", "USD", 500, 1],
  ] as const) {
    await commitDocument("product_variant", id, {
      product,
      sku: id,
      currency,
      priceCents,
      inventory,
      published: true,
    });
  }
  await commitReview("a-five", "a", 5);
  await commitReview("b-four", "b", 4);
  await commitReview("c-pending", "c", 5, "pending");
  await commitReview("hidden-five", "hidden", 5);

  const base = { page: 1, pageSize: 1, order: "title-asc" } as const;
  const price = { currency: "USD", minAmount: 400, maxAmount: 600 };
  expect(await browseCatalog({ ...base, filters: { price } })).toMatchObject({
    items: [expect.objectContaining({ id: "b" })],
    total: 1,
    pageCount: 1,
  });
  expect(
    await browseCatalog({ ...base, filters: { price, availability: "purchasable" } }),
  ).toMatchObject({ items: [], total: 0 });
  expect(await browseCatalog({ ...base, filters: { availability: "unavailable" } })).toMatchObject({
    items: [expect.objectContaining({ id: "b" })],
    total: 1,
  });
  expect(await browseCatalog({ ...base, filters: { availability: ["in-stock"] } })).toMatchObject({
    items: [expect.objectContaining({ id: "a" })],
    total: 1,
  });
  expect(
    await browseCatalog({ ...base, filters: { availability: ["out-of-stock", "on-backorder"] } }),
  ).toMatchObject({ items: [expect.objectContaining({ id: "b" })], total: 2 });
  expect(
    await browseCatalog({ ...base, filters: { availability: ["in-stock", "on-backorder"] } }),
  ).toMatchObject({ items: [expect.objectContaining({ id: "a" })], total: 2 });
  expect(
    await browseCatalog({
      ...base,
      filters: { price: { currency: "EUR", minAmount: 500 }, availability: ["on-backorder"] },
    }),
  ).toMatchObject({ items: [expect.objectContaining({ id: "c" })], total: 1 });
  expect(
    await browseCatalog({ ...base, filters: { availability: [], minRating: 4 } }),
  ).toMatchObject({ total: 2, pageCount: 2 });
  expect(await browseCatalog({ ...base, filters: { minRating: 4 }, page: 2 })).toMatchObject({
    items: [expect.objectContaining({ id: "b" })],
    total: 2,
    pageCount: 2,
  });
  expect(
    await browseCatalog({ ...base, filters: { price: { currency: "EUR", minAmount: 500 } } }),
  ).toMatchObject({ items: [expect.objectContaining({ id: "c" })], total: 1 });
  expect(await browseCatalog(base)).toMatchObject({ total: 3, pageCount: 3 });

  await expect(
    // @ts-expect-error Runtime callers may supply an unsupported availability value.
    browseCatalog({ ...base, filters: { availability: "unknown" } }),
  ).rejects.toThrow(RangeError);
  await expect(
    // @ts-expect-error Runtime callers may supply an unsupported availability list entry.
    browseCatalog({ ...base, filters: { availability: ["out-of-stock", "unknown"] } }),
  ).rejects.toThrow(RangeError);

  for (const filters of [
    { price: { currency: "XXX", minAmount: 0 } },
    { price: { currency: "USD", minAmount: 600, maxAmount: 400 } },
    { price: { currency: "USD", minAmount: -1 } },
    { price: { currency: "USD", maxAmount: 1.5 } },
    { price: { currency: "USD" } },
    { minRating: 0 },
    { minRating: 2.5 },
  ]) {
    await expect(browseCatalog({ ...base, filters })).rejects.toThrow(RangeError);
  }
}, 30_000);

it("selects multiple published categories and tags independently before pagination", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-catalog-multiselect-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, parent, published] of [
    ["drinkware", "", true],
    ["cups", "drinkware", true],
    ["plates", "", true],
    ["other", "", true],
    ["hidden", "", false],
  ] as const) {
    await commitDocument("product_category", id, {
      name: id,
      ...(parent ? { parent } : null),
      published,
    });
  }
  for (const [id, published] of [
    ["gift", true],
    ["sale", true],
    ["other", true],
    ["hidden", false],
  ] as const) {
    await commitDocument("product_tag", id, { name: id, published });
  }
  for (const [id, categories, tags, published] of [
    ["a", ["cups"], ["gift"], true],
    ["b", ["plates"], ["sale"], true],
    ["c", ["plates"], ["other"], true],
    ["d", ["other"], ["gift"], true],
    ["draft", ["cups"], ["gift"], false],
  ] as const) {
    await commitDocument("product", id, { title: id, categories, tags, published });
    await commitDocument("product_variant", id, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  const selection = { categoryIds: ["drinkware", "plates"], tagIds: ["gift", "sale"] };
  const first = await browseCatalog({ ...selection, page: 1, pageSize: 1, order: "title-asc" });
  const second = await browseCatalog({ ...selection, page: 2, pageSize: 1, order: "title-asc" });
  expect(first).toMatchObject({
    items: [expect.objectContaining({ id: "a" })],
    total: 2,
    pageCount: 2,
  });
  expect(second).toMatchObject({ items: [expect.objectContaining({ id: "b" })], total: 2 });
  const [cups, plates] = await Promise.all([
    readCatalog({ categoryIds: ["drinkware"], tagIds: ["gift"] }),
    readCatalog({ categoryIds: ["plates"], tagIds: ["sale"] }),
  ]);
  expect(cups.map(({ id }) => id)).toEqual(["a"]);
  expect(plates.map(({ id }) => id)).toEqual(["b"]);
  expect(await readCatalog({ categoryIds: ["drinkware", "hidden"] })).toEqual([]);
  expect(await readCatalog({ tagIds: ["gift", "missing"] })).toEqual([]);
  expect(
    (await readCatalog({ categoryId: "drinkware", categoryIds: ["plates"], tagId: "gift" })).map(
      ({ id }) => id,
    ),
  ).toEqual(["a"]);
}, 30_000);

it("projects the published product gallery in merchant order", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-gallery-preview-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product", "cup", {
    title: "Cup",
    published: true,
    image: "/primary.jpg",
    galleryImages: [{ image: "/first.jpg" }, { image: "/second.jpg" }],
  });
  await commitDocument("product_variant", "cup-variant", {
    product: "cup",
    sku: "CUP",
    currency: "USD",
    priceCents: 100,
    inventory: 1,
    published: true,
  });
  expect((await readCatalogProduct("cup"))?.galleryImages).toEqual(["/first.jpg", "/second.jpg"]);
});

it("projects only a single published brand on the product detail", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-brand-preview-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_brand", "public-brand", { name: "Acme", published: true });
  await commitDocument("product_brand", "private-brand", { name: "Secret", published: false });
  for (const [id, brands] of [
    ["single", ["public-brand"]],
    ["multiple", ["public-brand", "private-brand"]],
    ["private", ["private-brand"]],
  ] as const) {
    await commitDocument("product", id, { title: id, brands: [...brands], published: true });
    await commitDocument("product_variant", id + "-variant", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  expect((await readCatalogProduct("single"))?.brand).toBe("Acme");
  expect((await readCatalogProduct("multiple"))?.brand).toBeUndefined();
  expect((await readCatalogProduct("private"))?.brand).toBeUndefined();
  expect((await readCatalog()).every((product) => product.brand === undefined)).toBe(true);
});

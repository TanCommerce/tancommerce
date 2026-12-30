import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import type { JsonValue } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { tokenizeProductCsv } from "../src/product-csv-import.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { minMaxQuantity, minMaxQuantityCms } from "../../min-max-quantity/src/index.ts";
import { minMaxQuantityDefinition } from "../../min-max-quantity/src/definition.ts";
import { MIN_MAX_PRODUCT_CSV_COLUMNS } from "../../min-max-quantity/src/product-csv.ts";

let dataDir: string | undefined;
const staffToken = "quantity-rule-csv-admin";
const viewerToken = "quantity-rule-csv-viewer";
const origin = "https://quantity-csv.example.test";

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

async function setupCms() {
  dataDir = await mkdtemp(join(tmpdir(), "min-max-product-csv-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "csv-shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: {
        getUser: ({ request }) => {
          const token = request.headers.get("cookie")?.match(/^test-session=([\w-]+)$/)?.[1];
          return token === staffToken
            ? { id: "csv-admin", name: "CSV Admin", email: "admin@example.test", role: "admin" }
            : token === viewerToken
              ? {
                  id: "csv-viewer",
                  name: "CSV Viewer",
                  email: "viewer@example.test",
                  role: "viewer",
                }
              : null;
        },
      },
    },
  );
}

function callOp(
  name: string,
  input: { [key: string]: JsonValue } = {},
  options: { token?: string; method?: "GET" | "POST" } = {},
) {
  const method = options.method ?? "GET";
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  const headers = new Headers();
  if (options.token) {
    headers.set("cookie", `test-session=${options.token}`);
  }
  if (method === "POST") {
    headers.set("origin", origin);
    headers.set("content-type", "application/json");
  } else {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}

function productCsv(metaValues: ReadonlyArray<string>) {
  const headers = [
    "Type",
    "SKU",
    "Name",
    "Published",
    "Regular price",
    "TanCommerce currency",
    ...MIN_MAX_PRODUCT_CSV_COLUMNS,
  ];
  const row = ["simple", "CSV-MUG-1", "CSV mug", "1", "12.50", "USD", ...metaValues];
  return `${headers.join(",")}\n${row.join(",")}\n`;
}

it("round-trips WooCommerce product-level quantity metadata through the CMS product CSV operations", async () => {
  await setupCms();
  await commitDocument("product_category", "bulk", {
    name: "Bulk",
    slug: "bulk",
    published: true,
  });
  await commitDocument("product", "csv-mug", {
    title: "CSV mug",
    productType: "simple",
    categories: ["bulk"],
    published: true,
  });
  await commitDocument("product_variant", "csv-mug-variant", {
    product: "csv-mug",
    sku: "CSV-MUG-1",
    currency: "USD",
    priceCents: 1250,
    inventory: 10,
    isActive: true,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Store quantity rules",
    minOrderQuantity: 0,
    maxOrderQuantity: 0,
    rules: [
      { scope: "category", targetId: "bulk", step: 2 },
      {
        scope: "product",
        targetId: "csv-mug",
        min: 2,
        max: 8,
        excludeFromOrderRules: true,
        excludeFromCategoryGroupRules: true,
      },
    ],
    published: false,
  });

  const exported = await callOp("tancommerceExportProductsCsv", {}, { token: staffToken });
  expect(exported.status, await exported.clone().text()).toBe(200);
  const exportResult = z
    .object({
      result: z.object({ csv: z.string(), count: z.number(), omissions: z.array(z.unknown()) }),
    })
    .parse(await exported.json()).result;
  expect(exportResult.count).toBe(1);
  expect(exportResult.csv).toContain(MIN_MAX_PRODUCT_CSV_COLUMNS.join(","));
  expect(exportResult.csv).toContain(",2,8,,yes,yes\n");

  const imported = productCsv(["2", "8", "", "yes", "yes"]);
  const preview = await callOp(
    "tancommercePreviewProductsCsvImport",
    { csv: imported, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(preview.status, await preview.clone().text()).toBe(200);
  expect(await preview.json()).toMatchObject({ result: { status: "ready", errors: [] } });

  const result = await callOp(
    "tancommerceImportProductsCsv",
    { csv: imported, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(result.status, await result.clone().text()).toBe(200);
  expect(await result.json()).toMatchObject({ result: { status: "imported", updated: 1 } });

  const storage = await getStorage();
  const ruleSet = (
    await storage.queryDocuments({ collections: ["quantity_rule"], publishedOnly: false })
  ).items[0];
  expect(ruleSet?.published).toBe(false);
  expect(ruleSet?.doc.rules).toMatchObject([
    { scope: "category", targetId: "bulk", step: 2 },
    {
      scope: "product",
      targetId: "csv-mug",
      min: 2,
      max: 8,
      excludeFromOrderRules: true,
      excludeFromCategoryGroupRules: true,
    },
  ]);

  const publicConstraints = await callOp("tancommerceGetQuantityRule", {
    variantId: "csv-mug-variant",
  });
  expect(await publicConstraints.json()).toMatchObject({
    result: {
      min: 2,
      max: 8,
      step: null,
      categoryRules: [{ categoryId: "bulk", step: null }],
    },
  });
  const anonymousPrivateRules = await callOp("list", { collection: "quantity_rule" });
  expect(await anonymousPrivateRules.json()).toMatchObject({ result: { items: [], total: 0 } });
  const setCart = await callOp(
    "tancommerceSetCartItem",
    { variantId: "csv-mug-variant", quantity: 3 },
    { method: "POST" },
  );
  expect(setCart.status, await setCart.clone().text()).toBe(200);
});

it("rejects invalid custom meta and stale product-rule combinations before writing catalog data", async () => {
  await setupCms();
  await commitDocument("product", "csv-mug", {
    title: "CSV mug",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "csv-mug-variant", {
    product: "csv-mug",
    sku: "CSV-MUG-1",
    currency: "USD",
    priceCents: 1250,
    inventory: 10,
    isActive: true,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Store quantity rules",
    rules: [{ scope: "product", targetId: "csv-mug", max: 3 }],
    published: false,
  });

  const skippedWithInvalidMetadata = await callOp(
    "tancommercePreviewProductsCsvImport",
    { csv: productCsv(["5", "2", "", "no", "no"]), updateExisting: false },
    { token: staffToken, method: "POST" },
  );
  expect(await skippedWithInvalidMetadata.json()).toMatchObject({
    result: { status: "ready", count: 1, existing: 1, errors: [] },
  });

  const staleUpdate =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Meta: minimum_allowed_quantity\n" +
    "simple,CSV-MUG-1,CSV mug,1,12.50,USD,5\n";
  const preview = await callOp(
    "tancommercePreviewProductsCsvImport",
    { csv: staleUpdate, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(await preview.json()).toMatchObject({
    result: {
      status: "invalid",
      errors: [expect.objectContaining({ field: MIN_MAX_PRODUCT_CSV_COLUMNS[0] })],
    },
  });

  const malformed = productCsv(["-1", "2", "0", "perhaps", "no"]).replace(
    "CSV mug",
    "Changed title",
  );
  const imported = await callOp(
    "tancommerceImportProductsCsv",
    { csv: malformed, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(await imported.json()).toMatchObject({
    result: { status: "invalid", imported: 0, updated: 0 },
  });
  const stored = (await getStorage()).queryDocuments({
    collections: ["quantity_rule"],
    publishedOnly: false,
  });
  expect((await stored).items[0]?.doc.rules).toEqual([
    {
      scope: "product",
      targetId: "csv-mug",
      min: 0,
      max: 3,
      step: 0,
      combineVariations: false,
      excludeFromOrderRules: false,
      excludeFromCategoryRules: false,
      excludeFromCategoryGroupRules: false,
    },
  ]);
  const storedProduct = (await getStorage()).getDocument("product", "csv-mug");
  expect((await storedProduct)?.doc.title).toBe("CSV mug");

  const unknownMeta =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Meta: not_a_registered_rule\n" +
    "simple,CSV-MUG-1,Changed title,1,12.50,USD,yes\n";
  const unsupported = await callOp(
    "tancommercePreviewProductsCsvImport",
    { csv: unknownMeta, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(await unsupported.json()).toMatchObject({
    result: {
      status: "invalid",
      errors: expect.arrayContaining([
        expect.objectContaining({ field: "Meta: not_a_registered_rule", row: 2 }),
      ]),
    },
  });

  const emptyUnknownMeta =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Meta: unregistered_field\n" +
    "simple,CSV-MUG-1,CSV mug,1,12.50,USD,\n";
  const supported = await callOp(
    "tancommercePreviewProductsCsvImport",
    { csv: emptyUnknownMeta, updateExisting: true },
    { token: staffToken, method: "POST" },
  );
  expect(await supported.json()).toMatchObject({ result: { status: "ready", errors: [] } });
});

it("requires CMS staff access to export or import rule metadata", async () => {
  await setupCms();
  const deniedExport = await callOp("tancommerceExportProductsCsv", {}, { token: viewerToken });
  expect(deniedExport.status).toBe(403);

  const deniedImport = await callOp(
    "tancommerceImportProductsCsv",
    { csv: productCsv(["1", "", "", "no", "no"]) },
    { token: viewerToken, method: "POST" },
  );
  expect(deniedImport.status).toBe(403);

  const anonymousCollectionRead = await callOp("list", { collection: "quantity_rule" });
  expect(await anonymousCollectionRead.json()).toMatchObject({
    result: { items: [], total: 0 },
  });
});

it("reports broad category exclusions without exporting them as Group of exclusions", async () => {
  await setupCms();
  await commitDocument("product", "csv-mug", {
    title: "CSV mug",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "csv-mug-variant", {
    product: "csv-mug",
    sku: "CSV-MUG-1",
    currency: "USD",
    priceCents: 1250,
    inventory: 10,
    isActive: true,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Store quantity rules",
    rules: [{ scope: "product", targetId: "csv-mug", excludeFromCategoryRules: true }],
    published: false,
  });

  const exported = await callOp("tancommerceExportProductsCsv", {}, { token: staffToken });
  expect(exported.status, await exported.clone().text()).toBe(200);
  const result = z
    .object({ result: z.object({ csv: z.string(), omissions: z.array(z.unknown()) }) })
    .parse(await exported.json()).result;
  expect(result.csv).toContain(",no\n");
  expect(result.omissions).toContainEqual(
    expect.objectContaining({
      productId: "csv-mug",
      field: "Exclude from all category rules",
    }),
  );
});

it("fails closed when the transaction cannot lock the private quantity-rule collection", async () => {
  await setupCms();
  const storage = await getStorage();
  const originalTransaction = storage.transaction.bind(storage);
  const transaction = vi.spyOn(storage, "transaction").mockImplementation((callback) =>
    originalTransaction(async (tx) => {
      const lockCollection = tx.lockCollection;
      tx.lockCollection = undefined;
      try {
        return await callback(tx);
      } finally {
        tx.lockCollection = lockCollection;
      }
    }),
  );

  try {
    const response = await callOp(
      "tancommerceImportProductsCsv",
      { csv: productCsv(["2", "8", "", "no", "no"]) },
      { token: staffToken, method: "POST" },
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(
      (await storage.queryDocuments({ collections: ["product"], publishedOnly: false })).items,
    ).toHaveLength(0);
    expect(
      (await storage.queryDocuments({ collections: ["quantity_rule"], publishedOnly: false }))
        .items,
    ).toHaveLength(0);
  } finally {
    transaction.mockRestore();
  }
});

it("imports and exports variable product and variation quantity metadata atomically", async () => {
  await setupCms();
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  for (const [id, name] of [
    ["red", "Red"],
    ["blue", "Blue"],
  ]) {
    await commitDocument("product_attribute_term", id, {
      name,
      attribute: "color",
      published: true,
    });
  }
  const input = {
    sourceKey: "quantity-csv",
    apply: true,
    products: [
      {
        sourceId: 10,
        title: "Shirt",
        slug: "shirt",
        sku: "SHIRT",
        description: "",
        mpn: "",
        published: true,
        visibility: "visible",
        taxStatus: "taxable",
        taxClass: "",
        reviewsEnabled: true,
        soldIndividually: false,
        menuOrder: 0,
        termIds: ["red", "blue"],
        attributeBindings: [{ attributeId: "color", termIds: ["red", "blue"] }],
        csvMeta: { "Meta: minimum_allowed_quantity": "2", "Meta: maximum_allowed_quantity": "8" },
        variants: [
          {
            sourceId: 11,
            sku: "SHIRT-RED",
            termIds: ["red"],
            anyAttributeIds: [],
            menuOrder: 0,
            published: true,
            active: true,
            currency: "USD",
            priceCents: 1200,
            salePriceCents: null,
            trackInventory: true,
            inventory: 10,
            stockStatus: "in_stock",
            backorders: "no",
            virtual: false,
            csvMeta: { "Meta: minimum_allowed_quantity": "3", "Meta: minmax_cart_exclude": "yes" },
          },
        ],
      },
    ],
  };
  const call = (body: Record<string, JsonValue>, token = staffToken) =>
    callOp("tancommerceImportVariableCatalog", body, {
      token,
      method: "POST",
    });
  const invalid = structuredClone(input);
  invalid.products[0].variants[0].csvMeta["Meta: minimum_allowed_quantity"] = "bad";
  expect((await call(invalid)).status).not.toBe(200);
  expect((await call(input, viewerToken)).status).toBe(403);
  const preview = await call({ ...input, apply: false });
  expect(preview.status, await preview.clone().text()).toBe(200);
  const applied = await call(input);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const result = z
    .object({ result: z.object({ mappings: z.array(z.object({ productId: z.string() })) }) })
    .parse(await applied.json());
  const productId = result.result.mappings[0].productId;
  const exported = await callOp(
    "tancommerceExportVariableProductsCsv",
    { productIds: [productId] },
    { token: staffToken },
  );
  expect(exported.status, await exported.clone().text()).toBe(200);
  const csv = z.object({ result: z.object({ csv: z.string() }) }).parse(await exported.json())
    .result.csv;
  expect(csv).toContain("Meta: minimum_allowed_quantity");
  expect(csv).toContain("SHIRT-RED");
  const parsed = tokenizeProductCsv(csv);
  expect(parsed.issue).toBeUndefined();
  const [header, parent, variation] = parsed.records;
  const minimum = header.cells.indexOf("Meta: minimum_allowed_quantity");
  const exclusion = header.cells.indexOf("Meta: minmax_cart_exclude");
  expect(parent.cells[minimum]).toBe("2");
  expect(variation.cells[minimum]).toBe("3");
  expect(variation.cells[exclusion]).toBe("yes");
  const storage = await getStorage();
  const rules = await storage.queryDocuments({
    collections: ["quantity_rule"],
    publishedOnly: false,
    limit: 10,
  });
  expect(rules.items[0].doc.rules).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ scope: "product", targetId: productId, min: 2, max: 8 }),
      expect.objectContaining({ scope: "variant", min: 3, excludeFromOrderRules: true }),
    ]),
  );
  expect((await call(input)).status).toBe(200);
  const afterRetry = await storage.getDocument("quantity_rule", rules.items[0].id);
  expect(afterRetry?.doc._revision).toBe(rules.items[0].doc._revision);
}, 30_000);

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  readCatalogDefaultVariationTerms,
  readCatalogProduct,
  readCatalogProductDescriptiveAttributes,
  readCatalogVariationOptions,
  resolveCatalogVariation,
  searchCatalog,
} from "../src/catalog.ts";
import { activeSalePrice } from "../src/sale-pricing.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const responseSchema = z.object({
  result: z.object({
    status: z.enum(["ready", "imported"]),
    products: z.number(),
    unchanged: z.number(),
    mappings: z.array(
      z.object({
        sourceId: z.number(),
        productId: z.string(),
        variants: z.array(z.object({ variantId: z.string() })),
      }),
    ),
  }),
});

async function attributes() {
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  await commitDocument("product_attribute", "size", { name: "Size", published: true });
  for (const [id, attribute, published] of [
    ["red", "color", true],
    ["blue", "color", true],
    ["large", "size", true],
    ["hidden", "size", false],
  ] as const) {
    await commitDocument("product_attribute_term", id, {
      name: id[0].toUpperCase() + id.slice(1),
      attribute,
      published,
    });
  }
}

function fixture() {
  return {
    sourceKey: "woo-store-a",
    products: [
      {
        sourceId: 10,
        title: "Shirt",
        slug: "shirt",
        description: "Cotton",
        mpn: "",
        published: true,
        visibility: "visible",
        taxStatus: "taxable",
        taxClass: "",
        reviewsEnabled: true,
        soldIndividually: false,
        menuOrder: 0,
        termIds: ["red", "blue", "large"],
        attributeBindings: [
          { attributeId: "color", termIds: ["red", "blue"] },
          { attributeId: "size", termIds: ["large"] },
        ],
        variants: [
          {
            sourceId: 11,
            sku: "SHIRT-RED",
            termIds: ["red", "large"],
            anyAttributeIds: [],
            menuOrder: 0,
            published: true,
            active: true,
            currency: "USD",
            priceCents: 1200,
            salePriceCents: 1000,
            trackInventory: true,
            inventory: 3,
            stockStatus: "in_stock",
            backorders: "no",
            virtual: false,
          },
          {
            sourceId: 12,
            sku: "SHIRT-ANY",
            termIds: ["large"],
            anyAttributeIds: ["color"],
            menuOrder: 1,
            published: true,
            active: true,
            currency: "USD",
            priceCents: 1300,
            salePriceCents: null,
            trackInventory: false,
            inventory: 0,
            stockStatus: "in_stock",
            backorders: "no",
            virtual: false,
          },
        ],
      },
    ],
  };
}

function importCatalog(input: object, token: string = staff) {
  return op("tancommerceImportVariableCatalog", { token, method: "POST", input });
}

it("imports assigned default values and rejects conflicting defaults", async () => {
  await attributes();
  const input = fixture();
  const product = { ...input.products[0], defaultTermIds: ["red", "large"] };
  const request = { ...input, products: [product], apply: true };
  for (const defaultTermIds of [["red", "blue"], ["foreign"], ["red", "red"]]) {
    expect(
      (await importCatalog({ ...request, products: [{ ...product, defaultTermIds }] })).status,
    ).not.toBe(200);
  }
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const result = responseSchema.parse(await applied.json()).result;
  expect(await readCatalogDefaultVariationTerms(result.mappings[0].productId)).toEqual([
    "red",
    "large",
  ]);
  expect((await importCatalog(request)).status).toBe(200);
  expect((await importCatalog({ ...request, products: [input.products[0]] })).status).toBe(409);
});

it("previews, imports, resolves and safely retries mapped variable products", async () => {
  await attributes();
  const input = fixture();
  const preview = await importCatalog(input);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const planned = responseSchema.parse(await preview.json()).result;
  expect(planned).toMatchObject({ status: "ready", products: 1, unchanged: 0 });
  const storage = await getStorage();
  expect(await storage.getDocument("product", planned.mappings[0].productId)).toBeNull();
  const applied = await importCatalog({ ...input, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  const result = responseSchema.parse(await applied.json()).result;
  expect(result.mappings).toEqual(planned.mappings);
  const productId = result.mappings[0].productId;
  const [red, any] = result.mappings[0].variants;
  expect(await resolveCatalogVariation(productId, ["red", "large"])).toMatchObject({
    id: red.variantId,
  });
  expect(await resolveCatalogVariation(productId, ["blue", "large"])).toMatchObject({
    id: any.variantId,
  });
  const retry = await importCatalog({ ...input, apply: true });
  expect(retry.status, await retry.clone().text()).toBe(200);
  expect(responseSchema.parse(await retry.json()).result).toMatchObject({
    products: 0,
    unchanged: 1,
  });
  const original = await storage.getDocument("product_variant", red.variantId);
  expect(original).not.toBeNull();
  if (!original) {
    throw new Error("Missing imported variant.");
  }
  await commitDocument("product_variant", red.variantId, {
    ...original.doc,
    saleStartsOn: "2026-01-01",
  });
  expect((await importCatalog({ ...input, apply: true })).status).toBe(409);
  input.products[0].variants[0].priceCents = 1500;
  const conflict = await importCatalog({ ...input, apply: true });
  expect(conflict.status).toBe(409);
  expect((await storage.getDocument("product_variant", red.variantId))?.doc.priceCents).toBe(1200);
});

it("rejects unauthorized, foreign, ambiguous and duplicate mappings without writing", async () => {
  await attributes();
  for (const token of [viewer, "unknown"]) {
    expect((await importCatalog({ ...fixture(), apply: true }, token)).status).not.toBe(200);
  }
  for (const change of [
    (input: ReturnType<typeof fixture>) => {
      input.products[0].termIds.push("hidden");
    },
    (input: ReturnType<typeof fixture>) => {
      input.products[0].variants[0].termIds = ["large"];
    },
    (input: ReturnType<typeof fixture>) => {
      input.products[0].variants[1].menuOrder = 0;
    },
    (input: ReturnType<typeof fixture>) => {
      input.products[0].variants[1].sku = "SHIRT-RED";
    },
    (input: ReturnType<typeof fixture>) => {
      input.products[0].variants[1].anyAttributeIds = ["size"];
    },
  ]) {
    const input = fixture();
    change(input);
    const response = await importCatalog({ ...input, apply: true });
    expect(response.status, await response.clone().text()).not.toBe(200);
  }
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(products.items.some((row) => row.doc.slug === "shirt")).toBe(false);
});

it("rejects existing SKU or slug conflicts and non-atomic storage", async () => {
  await attributes();
  await commitDocument("product", "other-shirt", {
    title: "Other",
    slug: "shirt",
    published: true,
  });
  expect((await importCatalog({ ...fixture(), apply: true })).status).toBe(409);
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  try {
    Object.defineProperty(storage, "transactionMode", { configurable: true, value: "batch" });
    expect((await importCatalog({ ...fixture(), apply: true })).status).not.toBe(200);
  } finally {
    if (original) {
      Object.defineProperty(storage, "transactionMode", original);
    } else {
      Reflect.deleteProperty(storage, "transactionMode");
    }
  }
});

it("imports the Woo mapping through the staff API and resolves its wildcard", async () => {
  await attributes();
  const script = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/migration-variable-catalog.mjs", import.meta.url),
  );
  const fixturePath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/variable-catalog.json", import.meta.url),
  );
  const planned = z
    .object({
      request: z.object({
        sourceKey: z.string(),
        products: z.array(z.unknown()),
        apply: z.boolean(),
      }),
    })
    .parse(JSON.parse(execFileSync(process.execPath, [script, fixturePath], { encoding: "utf8" })));
  const response = await importCatalog({ ...planned.request, apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const product = result.mappings[0];
  expect(await resolveCatalogVariation(product.productId, ["red", "large"])).toMatchObject({
    id: product.variants[0].variantId,
  });
  expect(await resolveCatalogVariation(product.productId, ["blue", "large"])).toMatchObject({
    id: product.variants[1].variantId,
  });
  const storage = await getStorage();
  const source = JSON.parse(readFileSync(fixturePath, "utf8"));
  const observed = {
    evidenceRef: "local-cms-integration",
    observedAt: "2026-12-28T00:00:00.000Z",
    attributes: await Promise.all(
      ["color", "size"].map(async (id) => ({
        id,
        ...(await storage.getDocument("product_attribute", id))?.doc,
      })),
    ),
    terms: await Promise.all(
      ["red", "blue", "large"].map(async (id) => ({
        id,
        ...(await storage.getDocument("product_attribute_term", id))?.doc,
      })),
    ),
    products: [
      {
        sourceId: 10,
        productId: product.productId,
        document: (await storage.getDocument("product", product.productId))?.doc,
        variants: await Promise.all(
          product.variants.map(async (variant, index) => ({
            sourceId: index + 11,
            variantId: variant.variantId,
            document: (await storage.getDocument("product_variant", variant.variantId))?.doc,
          })),
        ),
      },
    ],
  };
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-variable-reconcile-"));
  try {
    const manifest = join(directory, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ ...source, targets: observed }));
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-variable-catalog.mjs",
        import.meta.url,
      ),
    );
    const report = JSON.parse(
      execFileSync(process.execPath, [reconcile, manifest], { encoding: "utf8" }),
    );
    expect(report).toMatchObject({
      reconciled: true,
      canCutOver: false,
      counts: { products: 1, variants: 2, matchedProducts: 1, matchedVariants: 2 },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("serializes simultaneous imports without duplicating products or variants", async () => {
  await attributes();
  const responses = await Promise.all(
    Array.from({ length: 2 }, () => importCatalog({ ...fixture(), apply: true })),
  );
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  const results = await Promise.all(
    responses.map(async (response) => responseSchema.parse(await response.json()).result),
  );
  expect(results.map((result) => result.products).reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(results.map((result) => result.unchanged).reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(results[0].mappings).toEqual(results[1].mappings);
});

it("imports variation MPN text independently of the parent", async () => {
  await attributes();
  const input = fixture();
  const product = input.products[0];
  const request = {
    ...input,
    apply: true,
    products: [
      {
        ...product,
        mpn: "PARENT-001",
        variants: [{ ...product.variants[0], mpn: "0000123400" }, product.variants[1]],
      },
    ],
  };
  const response = await importCatalog(request);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const storage = await getStorage();
  expect((await storage.getDocument("product", result.mappings[0].productId))?.doc.mpn).toBe(
    "PARENT-001",
  );
  expect(
    (await storage.getDocument("product_variant", result.mappings[0].variants[0].variantId))?.doc
      .mpn,
  ).toBe("0000123400");
  expect(
    (await storage.getDocument("product_variant", result.mappings[0].variants[1].variantId))?.doc
      .mpn ?? "",
  ).toBe("");
  const catalog = await readCatalogProduct(result.mappings[0].productId);
  expect(catalog?.mpn).toBe("PARENT-001");
  expect(
    catalog?.variants.find((variant) => variant.id === result.mappings[0].variants[0].variantId)
      ?.mpn,
  ).toBe("0000123400");
  expect(
    catalog?.variants.find((variant) => variant.id === result.mappings[0].variants[1].variantId),
  ).not.toHaveProperty("mpn");
  expect((await importCatalog(request)).status).toBe(200);
  expect(
    (
      await importCatalog({
        ...request,
        products: [
          {
            ...request.products[0],
            variants: [{ ...product.variants[0], mpn: "123400" }, product.variants[1]],
          },
        ],
      })
    ).status,
  ).toBe(409);
});

it("imports numeric variation GTINs and rejects duplicate or malformed identifiers", async () => {
  await attributes();
  const input = fixture();
  const product = input.products[0];
  const request = {
    ...input,
    apply: true,
    products: [
      {
        ...product,
        variants: [{ ...product.variants[0], gtin: "00012345678905" }, product.variants[1]],
      },
    ],
  };
  const response = await importCatalog(request);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const storage = await getStorage();
  expect(
    (await storage.getDocument("product_variant", result.mappings[0].variants[0].variantId))?.doc
      .gtin,
  ).toBe("00012345678905");
  expect((await importCatalog(request)).status).toBe(200);
  const duplicate = {
    ...request,
    products: [
      {
        ...product,
        variants: [
          { ...product.variants[0], gtin: "00012345678905" },
          { ...product.variants[1], gtin: "00012345678905" },
        ],
      },
    ],
  };
  expect((await importCatalog(duplicate)).status).toBe(409);
  const malformed = {
    ...request,
    products: [
      { ...product, variants: [{ ...product.variants[0], gtin: "ABC123" }, product.variants[1]] },
    ],
  };
  expect((await importCatalog(malformed)).status).not.toBe(200);
});

it("imports and reconciles parent-managed stock alongside independent variations", async () => {
  await attributes();
  const fixturePath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/variable-catalog.json", import.meta.url),
  );
  const script = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/migration-variable-catalog.mjs", import.meta.url),
  );
  const source = JSON.parse(readFileSync(fixturePath, "utf8"));
  Object.assign(source.source.products[0], {
    manage_stock: true,
    stock_quantity: 3,
    backorders: "notify",
  });
  Object.assign(source.source.variations[0].data, {
    manage_stock: "parent",
    stock_quantity: 3,
    backorders: "notify",
  });
  Object.assign(source.source.variations[1].data, { manage_stock: true, stock_quantity: 5 });
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-shared-import-"));
  try {
    const manifest = join(directory, "manifest.json");
    writeFileSync(manifest, JSON.stringify(source));
    const plan = z
      .object({ request: z.object({ products: z.array(z.unknown()), sourceKey: z.string() }) })
      .parse(JSON.parse(execFileSync(process.execPath, [script, manifest], { encoding: "utf8" })));
    const response = await importCatalog({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const result = responseSchema.parse(await response.json()).result;
    const product = result.mappings[0];
    const storage = await getStorage();
    const document = (await storage.getDocument("product", product.productId))?.doc;
    const shared = (await storage.getDocument("product_variant", product.variants[0].variantId))
      ?.doc;
    const independent = (
      await storage.getDocument("product_variant", product.variants[1].variantId)
    )?.doc;
    expect(document).toMatchObject({
      sharedStockEnabled: true,
      sharedStockQuantity: 3,
      backorders: "notify",
    });
    expect(shared).toMatchObject({ stockSource: "product", inventory: 0 });
    expect(independent).toMatchObject({ trackInventory: true, inventory: 5 });
    expect((await importCatalog({ ...plan.request, apply: true })).status).toBe(200);
    const observed = {
      evidenceRef: "local-shared-import",
      observedAt: "2026-12-28T00:00:00.000Z",
      attributes: await Promise.all(
        ["color", "size"].map(async (id) => ({
          id,
          ...(await storage.getDocument("product_attribute", id))?.doc,
        })),
      ),
      terms: await Promise.all(
        ["red", "blue", "large"].map(async (id) => ({
          id,
          ...(await storage.getDocument("product_attribute_term", id))?.doc,
        })),
      ),
      products: [
        {
          sourceId: 10,
          productId: product.productId,
          document,
          variants: [
            { sourceId: 11, variantId: product.variants[0].variantId, document: shared },
            { sourceId: 12, variantId: product.variants[1].variantId, document: independent },
          ],
        },
      ],
    };
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-variable-catalog.mjs",
        import.meta.url,
      ),
    );
    writeFileSync(manifest, JSON.stringify({ ...source, targets: observed }));
    expect(
      JSON.parse(execFileSync(process.execPath, [reconcile, manifest], { encoding: "utf8" })),
    ).toMatchObject({ reconciled: true, canCutOver: false });
    observed.products[0].document = document ? { ...document, sharedStockQuantity: 4 } : undefined;
    writeFileSync(manifest, JSON.stringify({ ...source, targets: observed }));
    expect(() =>
      execFileSync(process.execPath, [reconcile, manifest], { stdio: "pipe" }),
    ).toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("preserves parent SKUs and rejects collisions with products or variations", async () => {
  await attributes();
  const input = fixture();
  const withSku = { ...input, products: [{ ...input.products[0], sku: "SHIRT-PARENT" }] };
  const conflict = { ...input, products: [{ ...input.products[0], sku: "SHIRT-RED" }] };
  expect((await importCatalog({ ...conflict, apply: true })).status).toBe(409);
  await commitDocument("product", "other-product", {
    title: "Other",
    slug: "other",
    productType: "variable",
    sku: "SHIRT-PARENT",
    published: true,
  });
  expect((await importCatalog({ ...withSku, apply: true })).status).toBe(409);
  withSku.products[0].sku = "UNIQUE-PARENT";
  const response = await importCatalog({ ...withSku, apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const storage = await getStorage();
  expect((await storage.getDocument("product", result.mappings[0].productId))?.doc.sku).toBe(
    "UNIQUE-PARENT",
  );
  const catalogProduct = await readCatalogProduct(result.mappings[0].productId);
  expect(catalogProduct?.sku).toBe("UNIQUE-PARENT");
  expect(searchCatalog(catalogProduct ? [catalogProduct] : [], "UNIQUE-PARENT")).toHaveLength(1);
  expect((await importCatalog({ ...withSku, apply: true })).status).toBe(200);
});

it("requires matching store time zones for scheduled variation sales", async () => {
  await attributes();
  const input = fixture();
  const scheduled = {
    ...input,
    saleTimeZone: "America/New_York",
    products: [
      {
        ...input.products[0],
        variants: [
          {
            ...input.products[0].variants[0],
            saleStartsOn: "2026-03-08",
            saleEndsOn: "2026-03-08",
          },
          input.products[0].variants[1],
        ],
      },
    ],
  };
  expect((await importCatalog({ ...scheduled, apply: true })).status).toBe(409);
  await commitDocument("store_settings", "time-zone", {
    key: "time_zone",
    valueJson: "America/New_York",
    published: false,
  });
  const response = await importCatalog({ ...scheduled, apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const storage = await getStorage();
  const variant = await storage.getDocument(
    "product_variant",
    result.mappings[0].variants[0].variantId,
  );
  expect(variant?.doc).toMatchObject({ saleStartsOn: "2026-03-08", saleEndsOn: "2026-03-08" });
  for (const [instant, price] of [
    ["2026-03-08T04:59:59Z", null],
    ["2026-03-08T05:00:00Z", 1000],
    ["2026-03-09T03:59:59Z", 1000],
    ["2026-03-09T04:00:00Z", null],
  ] as const) {
    expect(
      activeSalePrice({
        regularPrice: 1200,
        enabled: true,
        salePrice: variant?.doc.salePriceCents,
        startsOn: variant?.doc.saleStartsOn,
        endsOn: variant?.doc.saleEndsOn,
        timeZone: "America/New_York",
        now: Date.parse(instant),
      }),
    ).toBe(price);
  }
  expect((await importCatalog({ ...scheduled, apply: true })).status).toBe(200);
  expect(
    (await importCatalog({ ...input, saleTimeZone: "America/New_York", apply: true })).status,
  ).toBe(409);
  expect(
    (await importCatalog({ ...scheduled, saleTimeZone: undefined, apply: true })).status,
  ).not.toBe(200);
  Object.assign(scheduled.products[0].variants[0], { saleStartsOn: "2026-03-09" });
  expect((await importCatalog({ ...scheduled, apply: true })).status).not.toBe(200);
});

it("imports descriptive attributes without making them variation choices", async () => {
  await attributes();
  await commitDocument("product_attribute", "material", { name: "Material", published: true });
  await commitDocument("product_attribute_term", "cotton", {
    name: "Cotton",
    attribute: "material",
    published: true,
  });
  await commitDocument("product_attribute_term", "hidden-material", {
    name: "Hidden",
    attribute: "material",
    published: false,
  });
  const input = fixture();
  const mapped = {
    ...input,
    products: [
      {
        ...input.products[0],
        descriptiveBindings: [{ attributeId: "material", termIds: ["cotton"] }],
      },
    ],
  };
  for (const binding of [
    { attributeId: "material", termIds: ["red"] },
    { attributeId: "material", termIds: ["hidden-material"] },
    { attributeId: "color", termIds: ["red"] },
  ]) {
    expect(
      (
        await importCatalog({
          ...input,
          products: [{ ...input.products[0], descriptiveBindings: [binding] }],
          apply: true,
        })
      ).status,
    ).toBe(409);
  }
  const response = await importCatalog({ ...mapped, apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const id = result.mappings[0].productId;
  expect(await readCatalogProductDescriptiveAttributes(id)).toEqual([
    { id: "material", name: "Material", terms: [{ id: "cotton", name: "Cotton" }] },
  ]);
  expect((await readCatalogVariationOptions(id)).map(({ id }) => id).sort()).toEqual([
    "color",
    "size",
  ]);
  expect(await resolveCatalogVariation(id, ["red", "large", "cotton"])).toBeNull();
  expect((await importCatalog({ ...mapped, apply: true })).status).toBe(200);
  expect((await importCatalog({ ...input, apply: true })).status).toBe(409);
  await commitDocument("product_attribute_term", "cotton", {
    name: "Cotton",
    attribute: "material",
    published: false,
  });
  expect(await readCatalogProductDescriptiveAttributes(id)).toEqual([]);
});

it("imports a Woo variable CSV plan through the authorized CMS operation", async () => {
  await attributes();
  const script = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/migration-variable-csv.mjs", import.meta.url),
  );
  const manifest = fileURLToPath(
    new URL(
      "../../../scripts/woocommerce-parity/fixtures/variable-csv-manifest.json",
      import.meta.url,
    ),
  );
  const plan = z
    .object({
      request: z.object({
        sourceKey: z.string(),
        products: z.array(z.unknown()),
        apply: z.boolean(),
      }),
    })
    .parse(JSON.parse(execFileSync(process.execPath, [script, manifest], { encoding: "utf8" })));
  const preview = await importCatalog(plan.request);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const applied = await importCatalog({ ...plan.request, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  const result = responseSchema.parse(await applied.json()).result;
  const storage = await getStorage();
  const product = result.mappings[0];
  expect((await storage.getDocument("product", product.productId))?.doc.sku).toBe("SHIRT");
  expect(
    (await storage.getDocument("product_variant", product.variants[0].variantId))?.doc.mpn,
  ).toBe("0000123400");
  expect(await resolveCatalogVariation(product.productId, ["blue", "large"])).toMatchObject({
    id: product.variants[1].variantId,
  });
  expect((await importCatalog({ ...plan.request, apply: true })).status).toBe(200);
});

it("persists low-stock overrides and preserves zero through retry", async () => {
  await attributes();
  const input = fixture();
  const product = input.products[0];
  const request = {
    ...input,
    products: [
      {
        ...product,
        lowStockAmount: 4,
        variants: product.variants.map((variant, index) => ({
          ...variant,
          ...(index === 0 ? { lowStockAmount: 0 } : null),
        })),
      },
    ],
    apply: true,
  };
  const response = await importCatalog(request);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = responseSchema.parse(await response.json()).result;
  const storage = await getStorage();
  const mapping = result.mappings[0];
  expect(
    (await storage.getDocument("product", mapping.productId))?.doc.lowStockAmountOverride,
  ).toEqual({ enabled: true, amount: 4 });
  expect(
    (await storage.getDocument("product_variant", mapping.variants[0].variantId))?.doc,
  ).toMatchObject({ lowStockAmountOverrideEnabled: true, lowStockAmount: 0 });
  expect((await importCatalog(request)).status).toBe(200);
});

it("rejects variable CSV metadata when its extension is unavailable", async () => {
  await attributes();
  const input = fixture();
  const product = {
    ...input.products[0],
    csvMeta: { "Meta: minimum_allowed_quantity": "2" },
  };
  const response = await importCatalog({ ...input, products: [product], apply: true });
  expect(response.status).toBe(409);
  const storage = await getStorage();
  const products = await storage.queryDocuments({
    collections: ["product"],
    publishedOnly: false,
    limit: 100,
  });
  expect(products.items.some((row) => row.doc.slug === "shirt")).toBe(false);
});

it("imports reviewed variable media only for staff and rejects unsafe paths and changed retries", async () => {
  await attributes();
  const input = fixture();
  const product = {
    ...input.products[0],
    images: ["/api/media/front.jpg", "/api/media/back.jpg"],
    variants: input.products[0].variants.map((variant, index) => ({
      ...variant,
      images: index === 0 ? ["/api/media/back.jpg"] : [],
    })),
  };
  const request = { ...input, products: [product], apply: true };
  expect((await importCatalog(request, viewer)).status).not.toBe(200);
  for (const images of [
    ["https://external.example/image.jpg"],
    ["/api/media/../secret"],
    ["/api/media/a", "/api/media/a"],
  ]) {
    expect(
      (await importCatalog({ ...request, products: [{ ...product, images }] })).status,
    ).not.toBe(200);
  }
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const mapping = responseSchema.parse(await applied.json()).result.mappings[0];
  const storage = await getStorage();
  expect((await storage.getDocument("product", mapping.productId))?.doc).toMatchObject({
    image: "/api/media/front.jpg",
    galleryImages: [{ image: "/api/media/back.jpg" }],
  });
  expect(
    (await storage.getDocument("product_variant", mapping.variants[0].variantId))?.doc,
  ).toMatchObject({
    image: "/api/media/back.jpg",
    galleryImages: [],
  });
  const catalog = await readCatalogProduct(mapping.productId);
  expect(catalog?.image).toBe("/api/media/front.jpg");
  expect(catalog?.galleryImages).toEqual(["/api/media/back.jpg"]);
  expect(
    catalog?.variants.find((variant) => variant.id === mapping.variants[0].variantId)?.image,
  ).toBe("/api/media/back.jpg");
  expect((await importCatalog(request)).status).toBe(200);
  expect(
    (
      await importCatalog({
        ...request,
        products: [{ ...product, images: ["/api/media/changed.jpg"] }],
      })
    ).status,
  ).toBe(409);
});

it("requires published taxonomy with the reviewed category ancestry and tag name", async () => {
  await attributes();
  await commitDocument("product_category", "clothing", { name: "Clothing", published: true });
  await commitDocument("product_category", "shirts", {
    name: "Shirts",
    parent: "clothing",
    published: true,
  });
  await commitDocument("product_tag", "summer", { name: "Summer", published: true });
  await commitDocument("product_tag", "hidden", { name: "Hidden", published: false });
  const input = fixture();
  const product = {
    ...input.products[0],
    categories: [{ id: "shirts", path: ["Clothing", "Shirts"] }],
    tags: [{ id: "summer", path: ["Summer"] }],
  };
  const request = { ...input, products: [product], apply: true };
  expect((await importCatalog(request, viewer)).status).not.toBe(200);
  for (const change of [
    { categories: [{ id: "shirts", path: ["Shirts"] }] },
    { categories: [{ id: "shirts", path: ["Wrong", "Shirts"] }] },
    { tags: [{ id: "hidden", path: ["Hidden"] }] },
    { tags: [{ id: "summer", path: ["Wrong"] }] },
    {
      tags: [
        { id: "summer", path: ["Summer"] },
        { id: "summer", path: ["Summer"] },
      ],
    },
  ]) {
    expect(
      (await importCatalog({ ...request, products: [{ ...product, ...change }] })).status,
    ).not.toBe(200);
  }
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const mapping = responseSchema.parse(await applied.json()).result.mappings[0];
  const storage = await getStorage();
  expect((await storage.getDocument("product", mapping.productId))?.doc).toMatchObject({
    categories: ["shirts"],
    tags: ["summer"],
  });
  expect((await importCatalog(request)).status).toBe(200);
  expect((await importCatalog({ ...request, products: [{ ...product, tags: [] }] })).status).toBe(
    409,
  );
});

it("converts reviewed variable measurements to store units and detects changed retries", async () => {
  await attributes();
  for (const [name, unit] of [
    ["tancommerceSaveWeightUnitSettings", "kg"],
    ["tancommerceSaveDimensionUnitSettings", "cm"],
  ]) {
    const response = await op(name, {
      token: staff,
      method: "POST",
      input: { unit, expectedVersion: "0" },
    });
    expect(response.status, await response.clone().text()).toBe(200);
  }
  const input = fixture();
  const product = {
    ...input.products[0],
    measurements: { weight: "2", length: "1", width: "", height: "2" },
    variants: input.products[0].variants.map((variant) => ({
      ...variant,
      measurements: { weight: "2", length: "1", width: "", height: "2" },
    })),
  };
  const request = {
    ...input,
    products: [product],
    measurementUnits: { weight: "lbs", dimension: "in" },
    apply: true,
  };
  expect((await importCatalog({ ...request, measurementUnits: {} })).status).not.toBe(200);
  expect((await importCatalog(request, viewer)).status).not.toBe(200);
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const mapping = responseSchema.parse(await applied.json()).result.mappings[0];
  const storage = await getStorage();
  for (const [collection, id] of [
    ["product", mapping.productId],
    ["product_variant", mapping.variants[0].variantId],
  ]) {
    expect((await storage.getDocument(collection, id))?.doc).toMatchObject({
      weight: "0.907185",
      length: "2.54",
      width: "",
      height: "5.08",
    });
  }
  expect((await importCatalog(request)).status).toBe(200);
  expect(
    (await importCatalog({ ...request, products: [{ ...product, measurements: { weight: "3" } }] }))
      .status,
  ).toBe(409);
});

it("validates published shipping classes for variable products and variants", async () => {
  await attributes();
  await commitDocument("shipping_class", "bulky", { name: "Bulky", published: true });
  await commitDocument("shipping_class", "hidden", { name: "Hidden", published: false });
  const input = fixture();
  const product = {
    ...input.products[0],
    shippingClass: { id: "bulky", name: "Bulky" },
    variants: input.products[0].variants.map((variant, index) => ({
      ...variant,
      shippingClass: index === 0 ? { id: "bulky", name: "Bulky" } : null,
    })),
  };
  const request = { ...input, products: [product], apply: true };
  for (const shippingClass of [
    { id: "hidden", name: "Hidden" },
    { id: "bulky", name: "Wrong" },
  ]) {
    expect(
      (await importCatalog({ ...request, products: [{ ...product, shippingClass }] })).status,
    ).not.toBe(200);
  }
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const mapping = responseSchema.parse(await applied.json()).result.mappings[0];
  const storage = await getStorage();
  expect((await storage.getDocument("product", mapping.productId))?.doc.shippingClass).toBe(
    "bulky",
  );
  expect(
    (await storage.getDocument("product_variant", mapping.variants[0].variantId))?.doc
      .shippingClass,
  ).toBe("bulky");
  expect(
    (await storage.getDocument("product_variant", mapping.variants[1].variantId))?.doc
      .shippingClass ?? "",
  ).toBe("");
  expect((await importCatalog(request)).status).toBe(200);
});

it("imports cyclic variable recommendations atomically and detects changed links on retry", async () => {
  await attributes();
  const input = fixture();
  const first = { ...input.products[0], upsellSourceIds: [20], crossSellSourceIds: [] };
  const second = {
    ...input.products[0],
    sourceId: 20,
    title: "Second shirt",
    slug: "second-shirt",
    upsellSourceIds: [],
    crossSellSourceIds: [10],
    variants: input.products[0].variants.map((variant) => ({
      ...variant,
      sourceId: variant.sourceId + 10,
      sku: variant.sku + "-TWO",
    })),
  };
  const request = { ...input, products: [first, second], apply: true };
  for (const links of [[10], [99], [20, 20]]) {
    expect(
      (
        await importCatalog({
          ...request,
          products: [{ ...first, upsellSourceIds: links }, second],
        })
      ).status,
    ).not.toBe(200);
  }
  expect((await importCatalog(request, viewer)).status).not.toBe(200);
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const { mappings } = responseSchema.parse(await applied.json()).result;
  const storage = await getStorage();
  expect((await storage.getDocument("product", mappings[0].productId))?.doc.upsells).toEqual([
    mappings[1].productId,
  ]);
  expect((await storage.getDocument("product", mappings[1].productId))?.doc.crossSells).toEqual([
    mappings[0].productId,
  ]);
  expect((await importCatalog(request)).status).toBe(200);
  expect(
    (await importCatalog({ ...request, products: [{ ...first, upsellSourceIds: [] }, second] }))
      .status,
  ).toBe(409);
});

it("retries an explicitly empty recommendation inventory without creating revisions", async () => {
  await attributes();
  const input = fixture();
  const request = {
    ...input,
    products: [{ ...input.products[0], upsellSourceIds: [], crossSellSourceIds: [] }],
    apply: true,
  };
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const { mappings } = responseSchema.parse(await applied.json()).result;
  expect((await importCatalog(request)).status).toBe(200);
  expect(
    (await (await getStorage()).getDocument("product", mappings[0].productId))?.doc._revision,
  ).toBe(1);
});

it("links to a reviewed published simple product only when its SKU and identity match", async () => {
  await attributes();
  await commitDocument("product", "simple-target", {
    title: "Simple",
    slug: "simple",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "simple-variant", {
    product: "simple-target",
    sku: "SIMPLE",
    published: true,
    currency: "USD",
    priceCents: 100,
  });
  const input = fixture();
  const request = {
    ...input,
    linkedProducts: [{ sourceId: 30, productId: "simple-target", sku: "SIMPLE" }],
    products: [{ ...input.products[0], upsellSourceIds: [30] }],
    apply: true,
  };
  for (const linkedProducts of [
    [{ sourceId: 30, productId: "missing", sku: "SIMPLE" }],
    [{ sourceId: 30, productId: "simple-target", sku: "WRONG" }],
    [{ sourceId: 10, productId: "simple-target", sku: "SIMPLE" }],
  ]) {
    expect((await importCatalog({ ...request, linkedProducts })).status).not.toBe(200);
  }
  const applied = await importCatalog(request);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const { mappings } = responseSchema.parse(await applied.json()).result;
  expect(
    (await (await getStorage()).getDocument("product", mappings[0].productId))?.doc.upsells,
  ).toEqual(["simple-target"]);
  expect((await importCatalog(request)).status).toBe(200);
  await commitDocument("product_variant", "unexpected-simple-variant", {
    product: "simple-target",
    sku: "OTHER-SIMPLE",
    published: true,
    currency: "USD",
    priceCents: 100,
  });
  expect((await importCatalog(request)).status).toBe(409);
});

function parityScript(name: string) {
  return fileURLToPath(new URL(`../../../scripts/woocommerce-parity/${name}`, import.meta.url));
}

function importProductCsv(csv: string, updateExisting = false) {
  return op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv, updateExisting },
  });
}

function runParityScript(name: string, args: Array<string>) {
  return execFileSync(process.execPath, [parityScript(name), ...args], { encoding: "utf8" });
}

it("rehearses mixed catalog links using actual staff exports and CMS observations", async () => {
  await attributes();
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-mixed-rehearsal-"));
  const manifestPath = join(directory, "manifest.json");
  const save = (value: object) => writeFileSync(manifestPath, JSON.stringify(value));
  try {
    const variable = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            "../../../scripts/woocommerce-parity/fixtures/variable-catalog.json",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    );
    variable.source.products[0].sku = "SHIRT-PARENT";
    variable.source.products[0].cross_sell_ids = [1];
    const simple = {
      id: 1,
      type: "simple",
      sku: "MUG",
      name: "Mug",
      slug: "ceramic-mug",
      status: "publish",
      regular_price: "12.00",
      sale_price: "",
      mpn: "",
      catalog_visibility: "visible",
      description: "Ceramic",
      tax_status: "taxable",
      tax_class: "",
      manage_stock: true,
      stock_quantity: 3,
      stock_status: "instock",
      backorders: "no",
      low_stock_amount: null,
      virtual: false,
      sold_individually: false,
      reviews_allowed: true,
      menu_order: 0,
    };
    const csv = (source: object) => {
      save(source);
      return runParityScript("migration-product-csv.mjs", [
        "--currency",
        "USD",
        "--prices-exclude-tax",
        "--csv",
        manifestPath,
      ]);
    };
    const simpleSource = {
      ...variable.source,
      products: [simple],
      variations: [],
    };
    const created = await importProductCsv(csv(simpleSource));
    expect(created.status, await created.clone().text()).toBe(200);
    const createdResult = await created.json();
    expect(createdResult, JSON.stringify(createdResult)).toMatchObject({
      result: { status: "imported", imported: 1 },
    });
    const storage = await getStorage();
    const simpleProducts = (
      await storage.queryDocuments({
        collections: ["product"],
        publishedOnly: false,
      })
    ).items;
    const mugVariants = (
      await storage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
    ).items;
    const importedMugVariant = mugVariants.find((row) => row.doc.sku === "MUG");
    const mug = simpleProducts.find((row) => row.id === importedMugVariant?.doc.product);
    expect(mug?.doc).toMatchObject({ productType: "simple", published: true });
    variable.source.linkedProducts = [
      {
        id: 1,
        type: "simple",
        status: "publish",
        sku: "MUG",
        targetProductId: mug?.id,
      },
    ];
    save(variable);
    const plan = z
      .object({
        request: z
          .object({ sourceKey: z.string(), products: z.array(z.unknown()), apply: z.boolean() })
          .passthrough(),
      })
      .parse(JSON.parse(runParityScript("migration-variable-catalog.mjs", [manifestPath])));
    const imported = await importCatalog({ ...plan.request, apply: true });
    expect(imported.status, await imported.clone().text()).toBe(200);
    const result = responseSchema.parse(await imported.json()).result;
    const shirt = result.mappings[0];
    const linkedSimple = { ...simple, upsell_ids: [10], cross_sell_ids: [] };
    const linkedSource = {
      ...simpleSource,
      products: [linkedSimple],
      linkedProducts: [{ id: 10, type: "variable", status: "publish", sku: "SHIRT-PARENT" }],
    };
    const updated = await importProductCsv(csv(linkedSource), true);
    expect(updated.status, await updated.clone().text()).toBe(200);
    expect(await updated.json()).toMatchObject({ result: { status: "imported", updated: 1 } });
    const exported = await op("tancommerceExportProductsCsv", {
      token: staff,
      input: { skus: ["MUG"] },
    });
    expect(exported.status, await exported.clone().text()).toBe(200);
    const productExport = z
      .object({
        result: z
          .object({
            bindings: z.array(
              z.object({ productId: z.string(), variantId: z.string(), sku: z.string() }),
            ),
          })
          .passthrough(),
      })
      .parse(await exported.json());
    const mugVariant = z
      .object({ productId: z.string(), variantId: z.string(), sku: z.string() })
      .parse(productExport.result.bindings.find((row) => row.sku === "MUG"));
    const observedAt = "2026-12-31T00:00:00.000Z";
    const document = async (collection: string, id: string) =>
      (await storage.getDocument(collection, id))?.doc;
    const variableTargets = {
      observedAt,
      evidenceRef: "local-cms",
      attributes: await Promise.all(
        ["color", "size"].map(async (id) => ({
          id,
          ...(await document("product_attribute", id)),
        })),
      ),
      terms: await Promise.all(
        ["red", "blue", "large"].map(async (id) => ({
          id,
          ...(await document("product_attribute_term", id)),
        })),
      ),
      products: [
        {
          sourceId: 10,
          productId: shirt.productId,
          document: await document("product", shirt.productId),
          variants: await Promise.all(
            shirt.variants.map(async (variant, index) => ({
              sourceId: index + 11,
              variantId: variant.variantId,
              document: await document("product_variant", variant.variantId),
            })),
          ),
        },
      ],
      linkedProducts: [
        {
          sourceId: 1,
          productId: mugVariant.productId,
          document: await document("product", mugVariant.productId),
          variants: [{ document: await document("product_variant", mugVariant.variantId) }],
        },
      ],
    };
    const variants = [
      { productId: 1, variationId: 0, targetVariantId: mugVariant.variantId },
      ...shirt.variants.map((variant, index) => ({
        productId: 10,
        variationId: index + 11,
        targetVariantId: variant.variantId,
      })),
    ];
    const bindings = variants.map((variant, index) => ({
      ...variant,
      sku: ["MUG", "SHIRT-RED", "SHIRT-ANY"][index],
      ...(index === 0 ? { targetProductId: mugVariant.productId } : null),
      observedAt,
      evidenceRef: "local-cms",
    }));
    save({
      mappingVersion: "v1",
      sourceSnapshotRef: "local",
      source: {
        ...variable.source,
        products: [linkedSimple, ...variable.source.products],
        customers: [],
        orders: [],
        refunds: [],
        downloadPermissions: [],
        taxRates: [],
      },
      productOptions: { currency: "USD", priceBasis: "exclusive" },
      knownTaxClasses: [],
      mappings: { variants, customers: [], orders: [], refunds: [] },
      targets: {
        products: [productExport],
        catalogBindings: bindings,
        taxRates: null,
        customers: [],
        orders: [],
        orderBindings: [],
        payments: [],
      },
      variableCatalog: {
        mappings: variable.mappings,
        options: variable.options,
        targets: variableTargets,
      },
    });
    const execution = spawnSync(
      process.execPath,
      [parityScript("migration-rehearsal.mjs"), manifestPath],
      { encoding: "utf8" },
    );
    const report = JSON.parse(execution.stdout);
    expect(report, JSON.stringify(report.checks)).toMatchObject({
      localChecksPassed: true,
      canCutOver: false,
    });
    expect(execution.status).toBe(0);
    productExport.result.bindings.push({ ...mugVariant });
    const tampered = JSON.parse(readFileSync(manifestPath, "utf8"));
    tampered.targets.products = [productExport];
    save(tampered);
    const rejected = spawnSync(
      process.execPath,
      [parityScript("migration-rehearsal.mjs"), manifestPath],
      {
        encoding: "utf8",
      },
    );
    expect(rejected.status).toBe(1);
    expect(JSON.parse(rejected.stdout)).toMatchObject({
      localChecksPassed: false,
      checks: { variations: { status: "blocked" } },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

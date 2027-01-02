import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  getAs,
  getStorage,
  publicContext,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

function openStore(dataDir: string) {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=1"
          ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
          : null,
    },
  });
}

function operation(name: string, input?: object, staff = true) {
  const url = new URL(`https://store.example.test/api/cms/v1/ops/${name}`);
  const headers = new Headers();
  if (staff) {
    headers.set("cookie", "staff=1");
  }
  if (input) {
    headers.set("origin", url.origin);
    headers.set("content-type", "application/json");
  }
  return createCmsApiHandler()(
    new Request(url, {
      method: input ? "POST" : "GET",
      headers,
      body: input ? JSON.stringify(input) : undefined,
    }),
  );
}

function script(name: string) {
  return fileURLToPath(new URL(`../../../scripts/woocommerce-parity/${name}`, import.meta.url));
}

it("reconciles authenticated Woo catalog and tax imports after a closed-store restore", async () => {
  const root = await mkdtemp(join(tmpdir(), "tancommerce-migration-restore-"));
  const source = join(root, "store");
  const backup = join(root, "backup");
  const restored = join(root, "restored");
  const productsPath = join(root, "products.json");
  const taxesPath = join(root, "taxes.json");
  const classesPath = join(root, "classes.json");
  const classSourcePath = join(root, "class-source.json");
  const prioritiesPath = join(root, "priorities.json");
  const classExportPath = join(root, "class-export.json");
  const csvPath = join(root, "products.csv");
  const productExportPath = join(root, "products-export.json");
  const taxExportPath = join(root, "tax-export.json");
  try {
    const products = {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      products: [
        {
          id: 1,
          type: "simple",
          sku: "MUG-1",
          name: "Mug",
          slug: "mug",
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
        },
      ],
    };
    const taxes = {
      woocommerceVersion: "11.4.1",
      taxRates: [
        {
          id: 1,
          country: "US",
          state: "CA",
          postcodes: [],
          cities: [],
          rate: "8.2500",
          name: "California",
          priority: 1,
          compound: false,
          shipping: true,
          order: 0,
          class: "standard",
        },
        {
          id: 2,
          country: "US",
          state: "CA",
          postcodes: [],
          cities: [],
          rate: "2.0000",
          name: "Reduced",
          priority: 2,
          compound: false,
          shipping: false,
          order: 0,
          class: "reduced",
        },
      ],
    };
    await Promise.all([
      writeFile(productsPath, JSON.stringify(products)),
      writeFile(taxesPath, JSON.stringify(taxes)),
      writeFile(classesPath, JSON.stringify(["reduced"])),
      writeFile(
        classSourcePath,
        JSON.stringify({
          woocommerceVersion: "11.4.1",
          taxClasses: [{ slug: "reduced", name: "Reduced" }],
        }),
      ),
      writeFile(prioritiesPath, JSON.stringify([{ slug: "reduced", order: 2 }])),
    ]);
    const productCsv = execFileSync(
      process.execPath,
      [
        script("migration-product-csv.mjs"),
        "--currency",
        "USD",
        "--prices-exclude-tax",
        "--csv",
        productsPath,
      ],
      { encoding: "utf8" },
    );
    const taxCsv = execFileSync(
      process.execPath,
      [script("migration-tax-csv.mjs"), taxesPath, classesPath, "--csv"],
      { encoding: "utf8" },
    );
    await writeFile(csvPath, productCsv);
    const classBundle: unknown = JSON.parse(
      execFileSync(
        process.execPath,
        [script("migration-tax-classes.mjs"), classSourcePath, prioritiesPath, "--bundle"],
        { encoding: "utf8" },
      ),
    );
    openStore(source);
    const classPreview = await operation("tancommercePreviewTaxClassImport", {
      bundle: classBundle,
    });
    expect(classPreview.status).toBe(200);
    const { z } = await import("zod");
    const preview = z
      .object({ result: z.object({ previewToken: z.hash("sha256") }) })
      .parse(await classPreview.json());
    const classImport = await operation("tancommerceImportTaxClasses", {
      bundle: classBundle,
      previewToken: preview.result.previewToken,
    });
    expect(classImport.status).toBe(200);
    expect(await classImport.json()).toMatchObject({ result: { created: 1 } });
    const denied = await operation("tancommerceImportProductsCsv", { csv: productCsv }, false);
    expect(denied.status).not.toBe(200);
    for (const [name, csv] of [
      ["tancommerceImportProductsCsv", productCsv],
      ["tancommerceImportTaxRateCsv", taxCsv],
    ]) {
      const response = await operation(name, {
        csv,
        ...(name === "tancommerceImportTaxRateCsv" ? { deduplicate: true } : null),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ result: { status: "imported" } });
    }
    await closeStore();
    await cp(source, backup, { recursive: true });
    await cp(backup, restored, { recursive: true });
    openStore(restored);
    const productRetry = await operation("tancommerceImportProductsCsv", { csv: productCsv });
    expect(productRetry.status).toBe(200);
    expect(await productRetry.json()).toMatchObject({
      result: { status: "imported", imported: 0, updated: 0, skipped: 1 },
    });
    const taxRetry = await operation("tancommerceImportTaxRateCsv", {
      csv: taxCsv,
      deduplicate: true,
    });
    expect(taxRetry.status).toBe(200);
    expect(await taxRetry.json()).toMatchObject({
      result: { status: "imported", count: 0, unchanged: 2 },
    });
    const classExport = await operation("tancommerceExportTaxClasses");
    expect(classExport.status).toBe(200);
    const classData: unknown = await classExport.json();
    const targetClasses = z
      .object({
        result: z.object({
          formatVersion: z.literal(1),
          classes: z.array(
            z.object({
              name: z.string(),
              slug: z.string(),
              order: z.int(),
            }),
          ),
        }),
      })
      .parse(classData).result;
    await writeFile(classExportPath, JSON.stringify(targetClasses));
    const classReport: unknown = JSON.parse(
      execFileSync(
        process.execPath,
        [script("reconcile-tax-classes.mjs"), classSourcePath, prioritiesPath, classExportPath],
        { encoding: "utf8" },
      ),
    );
    expect(classReport).toMatchObject({ matched: true, issues: [] });
    const productExport = await operation("tancommerceExportProductsCsv");
    const taxExport = await operation("tancommerceExportTaxRates");
    expect(productExport.status).toBe(200);
    expect(taxExport.status).toBe(200);
    const productExportData: unknown = await productExport.json();
    const taxExportData: unknown = await taxExport.json();
    await Promise.all([
      writeFile(productExportPath, JSON.stringify(productExportData)),
      writeFile(taxExportPath, JSON.stringify(taxExportData)),
    ]);
    const productReport = JSON.parse(
      execFileSync(
        process.execPath,
        [script("reconcile-product-csv.mjs"), "--expected", csvPath, "--target", productExportPath],
        { encoding: "utf8" },
      ),
    );
    const taxReport = JSON.parse(
      execFileSync(
        process.execPath,
        [script("reconcile-tax-rates.mjs"), taxesPath, classesPath, taxExportPath],
        { encoding: "utf8" },
      ),
    );
    expect(productReport).toMatchObject({ reconciled: true, counts: { matched: 1 } });
    expect(taxReport).toMatchObject({ reconciled: true, counts: { matched: 2 } });
    expect((await operation("tancommerceExportProductsCsv", undefined, false)).status).not.toBe(
      200,
    );
    const storage = await getStorage();
    const variants = await storage.queryDocuments({
      collections: ["product_variant"],
      publishedOnly: false,
    });
    const variant = variants.items.find((item) => item.doc.sku === "MUG-1");
    if (!variant) {
      throw new Error("Restored variant is missing.");
    }
    const manifest = {
      mappingVersion: "fixture-v1",
      sourceSnapshotRef: "local-fixture",
      source: {
        ...products,
        taxRates: taxes.taxRates,
        variations: [],
        customers: [],
        orders: [],
        refunds: [],
        downloadPermissions: [],
      },
      productOptions: { currency: "USD", priceBasis: "exclusive" },
      knownTaxClasses: ["reduced"],
      mappings: {
        variants: [{ productId: 1, variationId: 0, targetVariantId: variant.id }],
        customers: [],
        orders: [],
        refunds: [],
      },
      targets: {
        products: [productExportData],
        catalogBindings: [
          {
            productId: 1,
            targetVariantId: variant.id,
            sku: variant.doc.sku,
            observedAt: new Date().toISOString(),
            evidenceRef: "local-variant-read",
          },
        ],
        taxRates: taxExportData,
        customers: [],
        orders: [],
        orderBindings: [],
        payments: [],
      },
    };
    const manifestPath = join(root, "rehearsal.json");
    await writeFile(manifestPath, JSON.stringify(manifest));
    const rehearsal = JSON.parse(
      execFileSync(process.execPath, [script("migration-rehearsal.mjs"), manifestPath], {
        encoding: "utf8",
      }),
    );
    expect(rehearsal).toMatchObject({ localChecksPassed: true, canCutOver: false });
    const rates = await storage.queryDocuments({ collections: ["tax_rate"], publishedOnly: false });
    expect(rates.items).toHaveLength(2);
    const rateId = rates.items[0]?.id;
    expect(rateId).toBeDefined();
    if (!rateId) {
      throw new Error("Restored tax rate is missing.");
    }
    expect(rates.items[0]?.doc).toMatchObject({ name: "California", rateBps: 825 });
    const publicRate = await getAs(publicContext(), { collection: "tax_rate", id: rateId });
    expect(publicRate?.doc).not.toHaveProperty("name");
    expect(publicRate?.doc).not.toHaveProperty("country");
    expect(publicRate?.doc).not.toHaveProperty("rateBps");
    await closeStore();
    openStore(source);
    expect(
      (await getAs(systemContext("verify original store"), { collection: "tax_rate", id: rateId }))
        ?.doc,
    ).toMatchObject({ name: "California", rateBps: 825 });
  } finally {
    await closeStore();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

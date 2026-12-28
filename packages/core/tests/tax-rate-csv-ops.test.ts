import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  calculateCheckoutTax,
  loadPublishedTaxRateCandidates,
  matchTaxRates,
  parseTaxRateCsv,
} from "../src/index.ts";
import { context, editor, op, owner, staff, viewer } from "./checkout-fixture.ts";

const header =
  "Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class";
const issue = z.object({ row: z.number(), field: z.string(), message: z.string() });
const importResultSchema = z.object({
  result: z.object({
    status: z.enum(["ready", "invalid", "imported"]),
    count: z.number(),
    errors: z.array(issue),
  }),
});
const exportResultSchema = z.object({
  result: z.object({ csv: z.string(), count: z.number() }),
});

function importResult(value: unknown) {
  return importResultSchema.parse(value).result;
}

function exportResult(value: unknown) {
  return exportResultSchema.parse(value).result;
}

function migrationScript(name: string) {
  return fileURLToPath(new URL(`../../../scripts/woocommerce-parity/${name}`, import.meta.url));
}

it("reconciles a Woo tax plan against the authenticated CMS export", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tancommerce-tax-migration-"));
  try {
    await commitDocument("tax_class", "reduced-rate", {
      name: "Reduced Rate",
      slug: "reduced-rate",
      published: true,
    });
    const source = {
      woocommerceVersion: "11.4.1",
      taxRates: [
        {
          id: 1,
          country: "US",
          state: "CA",
          postcodes: ["94103", "94104"],
          cities: ["San Francisco"],
          rate: "8.2500",
          name: "Local tax",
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
          name: "Reduced tax",
          priority: 2,
          compound: true,
          shipping: false,
          order: 0,
          class: "reduced-rate",
        },
      ],
    };
    const sourcePath = join(directory, "source.json");
    const classesPath = join(directory, "classes.json");
    const targetPath = join(directory, "target.json");
    await writeFile(sourcePath, JSON.stringify(source));
    await writeFile(classesPath, JSON.stringify(["reduced-rate"]));
    const csv = execFileSync(
      process.execPath,
      [migrationScript("migration-tax-csv.mjs"), sourcePath, classesPath, "--csv"],
      { encoding: "utf8" },
    );
    const preview = await op("tancommercePreviewTaxRateCsv", {
      token: staff,
      method: "POST",
      input: { csv },
    });
    expect(preview.status).toBe(200);
    expect(importResult(await preview.json())).toMatchObject({ status: "ready", count: 2 });
    const imported = await op("tancommerceImportTaxRateCsv", {
      token: staff,
      method: "POST",
      input: { csv },
    });
    expect(imported.status).toBe(200);
    expect(importResult(await imported.json())).toMatchObject({ status: "imported", count: 2 });
    const exported = await op("tancommerceExportTaxRates", { token: staff });
    expect(exported.status).toBe(200);
    const target = exportResult(await exported.json());
    await writeFile(targetPath, JSON.stringify(target));
    const args = [migrationScript("reconcile-tax-rates.mjs"), sourcePath, classesPath, targetPath];
    const report = z.object({ reconciled: z.boolean(), counts: z.object({ matched: z.number() }) });
    expect(
      report.parse(JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" }))),
    ).toMatchObject({
      reconciled: true,
      counts: { matched: 2 },
    });
    await writeFile(targetPath, JSON.stringify({ ...target, count: 3 }));
    expect(spawnSync(process.execPath, args).status).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function taxRateRows() {
  const storage = await getStorage();
  return storage.queryDocuments({
    collections: ["tax_rate"],
    publishedOnly: true,
    limit: 100,
    offset: 0,
  });
}

it("retries identical tax CSV imports without duplicating or overwriting edited rates", async () => {
  const csv = `${header}\nUS,CA,*,*,8.25,First tax,1,0,1,\nUS,NY,*,*,4.00,Second tax,1,0,1,`;
  const importRates = () =>
    op("tancommerceImportTaxRateCsv", {
      token: staff,
      method: "POST",
      input: { csv, deduplicate: true },
    });
  const first = await importRates();
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: { status: "imported", count: 2, unchanged: 0 },
  });
  const retry = await importRates();
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({
    result: { status: "imported", count: 0, unchanged: 2 },
  });
  const rows = await taxRateRows();
  expect(rows.items).toHaveLength(2);
  const row = rows.items[1];
  if (!row) {
    throw new Error("Expected the second imported tax rate.");
  }
  await commitDocument(
    "tax_rate",
    row.id,
    { ...row.doc, rateBps: 999 },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(row.doc._revision),
    },
  );
  const conflict = await importRates();
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ error: { code: "CONFLICT" } });
  const after = await taxRateRows();
  expect(after.items).toHaveLength(2);
  expect(after.items.find((item) => item.id === row.id)?.doc.rateBps).toBe(999);
});

it("requires collection locks for retry-safe tax imports", async () => {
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
    const response = await op("tancommerceImportTaxRateCsv", {
      token: staff,
      method: "POST",
      input: { csv: `${header}\nUS,CA,*,*,8.25,Sales tax,1,0,1,`, deduplicate: true },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    expect((await taxRateRows()).items).toHaveLength(0);
  } finally {
    transaction.mockRestore();
  }
});

it("serializes concurrent retries of the same tax CSV", async () => {
  const csv = `${header}\nUS,CA,*,*,8.25,Sales tax,1,0,1,`;
  const responses = await Promise.all(
    Array.from({ length: 2 }, () =>
      op("tancommerceImportTaxRateCsv", {
        token: staff,
        method: "POST",
        input: { csv, deduplicate: true },
      }),
    ),
  );
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  const results = await Promise.all(
    responses.map(
      async (response) =>
        z
          .object({ result: z.object({ count: z.number(), unchanged: z.number() }) })
          .parse(await response.json()).result,
    ),
  );
  expect(results.map((result) => result.count).reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(results.map((result) => result.unchanged).reduce((sum, count) => sum + count, 0)).toBe(1);
  expect((await taxRateRows()).items).toHaveLength(1);
});

it("previews and imports published rates, then exports the same fields", async () => {
  await commitDocument("tax_class", "reduced-rate", {
    name: "Reduced Rate",
    slug: "reduced-rate",
    published: true,
  });
  const csv =
    `${header}\nUS,CA,94103;94104,"San Francisco; Oakland",8.25,` +
    `"VAT, local",1,1,0,reduced-rate`;
  const previewResponse = await op("tancommercePreviewTaxRateCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(previewResponse.status).toBe(200);
  expect(importResult(await previewResponse.json())).toMatchObject({
    status: "ready",
    count: 1,
    errors: [],
  });

  const importResponse = await op("tancommerceImportTaxRateCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(importResponse.status, await importResponse.clone().text()).toBe(200);
  expect(importResult(await importResponse.json())).toMatchObject({
    status: "imported",
    count: 1,
    errors: [],
  });

  const rows = await taxRateRows();
  expect(rows.items).toHaveLength(1);
  expect(rows.items[0]?.doc).toMatchObject({
    name: "VAT, local",
    country: "US",
    region: "CA",
    rateBps: 825,
    priority: 1,
    taxClass: "reduced-rate",
    compound: true,
    shipping: false,
    published: true,
  });

  const exportResponse = await op("tancommerceExportTaxRates", { token: staff });
  expect(exportResponse.status).toBe(200);
  const exported = exportResult(await exportResponse.json());
  expect(exported).toMatchObject({
    count: 1,
    csv: expect.stringContaining('"VAT, local"'),
  });
  expect(parseTaxRateCsv(exported.csv, new Set(["reduced-rate"]))).toMatchObject({
    errors: [],
    rows: [
      {
        row: 2,
        name: "VAT, local",
        country: "US",
        region: "CA",
        postcodes: ["94103", "94104"],
        cities: ["San Francisco", "Oakland"],
        rateBps: 825,
        priority: 1,
        compound: true,
        shipping: false,
        taxClass: "reduced-rate",
      },
    ],
  });
});

it("validates every row before writing any tax rates", async () => {
  const csv = `${header}\nUS,CA,*,*,8.25,Valid,1,0,1,\nUS,CA,*,*,8.875,Unsupported,1,0,1,`;
  const previewResponse = await op("tancommercePreviewTaxRateCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(importResult(await previewResponse.json())).toMatchObject({
    status: "invalid",
    count: 0,
    errors: [expect.objectContaining({ row: 3, field: "rate" })],
  });

  const importResponse = await op("tancommerceImportTaxRateCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(importResponse.status).toBe(200);
  expect(importResult(await importResponse.json())).toMatchObject({
    status: "invalid",
    count: 0,
  });
  expect((await taxRateRows()).items).toHaveLength(0);
});

it("rejects batch and composite storage before importing any rates", async () => {
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  const transaction = vi.spyOn(storage, "transaction");
  const csv = `${header}\nUS,CA,*,*,8.25,Sales tax,1,0,1,`;

  try {
    for (const transactionMode of ["batch", "composite"] as const) {
      Object.defineProperty(storage, "transactionMode", {
        configurable: true,
        value: transactionMode,
      });
      const response = await op("tancommerceImportTaxRateCsv", {
        token: staff,
        method: "POST",
        input: { csv },
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
      expect(transaction).not.toHaveBeenCalled();
      expect((await taxRateRows()).items).toHaveLength(0);
    }
  } finally {
    transaction.mockRestore();
    if (original) {
      Object.defineProperty(storage, "transactionMode", original);
    } else {
      Reflect.deleteProperty(storage, "transactionMode");
    }
  }
});

it("imports wildcard locations as unrestricted for destinations without a postcode", async () => {
  const csv = `${header}\n*,*,*,*,8.25,Global VAT,1,0,1,`;
  const response = await op("tancommerceImportTaxRateCsv", {
    token: editor,
    method: "POST",
    input: { csv },
  });
  expect(response.status).toBe(200);
  expect(importResult(await response.json())).toMatchObject({ status: "imported", count: 1 });

  const rates = await loadPublishedTaxRateCandidates();
  expect(matchTaxRates({ rates, destination: { country: "US" } })).toMatchObject([
    { rateBps: 825, taxClass: "" },
  ]);
});

it("requires an authenticated CMS staff member for tax-rate operations", async () => {
  const csv = `${header}\nUS,CA,*,*,8.25,VAT,1,0,1,`;
  for (const token of [undefined, owner, viewer]) {
    const previewResponse = await op("tancommercePreviewTaxRateCsv", {
      token,
      method: "POST",
      input: { csv },
    });
    expect(previewResponse.status).not.toBe(200);
    const importResponse = await op("tancommerceImportTaxRateCsv", {
      token,
      method: "POST",
      input: { csv },
    });
    expect(importResponse.status).not.toBe(200);
    const exportResponse = await op("tancommerceExportTaxRates", { token });
    expect(exportResponse.status).not.toBe(200);
  }
  expect((await taxRateRows()).items).toHaveLength(0);
});

it("rejects cross-origin CSV imports before writing tax-rate records", async () => {
  const response = await op("tancommerceImportTaxRateCsv", {
    token: staff,
    method: "POST",
    requestOrigin: "https://attacker.example.test",
    input: { csv: `${header}\nUS,CA,*,*,8.25,Sales tax,1,0,1,` },
  });

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect((await taxRateRows()).items).toHaveLength(0);
});

it("rolls back earlier imported rows when a later CMS commit conflicts", async () => {
  await commitDocument("tax_rate", "tax-rate-00000000-0000-4000-8000-000000000002", {
    name: "Existing tax rate",
    country: "US",
    region: "CA",
    rateBps: 500,
    priority: 1,
    taxClass: "",
    postcodes: [],
    cities: [],
    compound: false,
    shipping: true,
    published: true,
  });
  const idSequence = vi
    .spyOn(globalThis.crypto, "randomUUID")
    .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
    .mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
  try {
    const csv = `${header}\nUS,CA,*,*,8.25,First rate,1,0,1,\nUS,CA,*,*,9.25,Second rate,1,0,1,`;
    const response = await op("tancommerceImportTaxRateCsv", {
      token: staff,
      method: "POST",
      input: { csv },
    });
    expect(response.status, await response.clone().text()).toBe(409);
    const rows = await taxRateRows();
    expect(rows.items).toHaveLength(1);
    expect(rows.items[0]).toMatchObject({
      id: "tax-rate-00000000-0000-4000-8000-000000000002",
      doc: { name: "Existing tax rate" },
    });
  } finally {
    idSequence.mockRestore();
  }
});

it("does not include unpublished tax-rate documents in export", async () => {
  await commitDocument("tax_rate", "draft-tax-rate", {
    name: "Draft rate",
    country: "US",
    region: "CA",
    rateBps: 825,
    priority: 1,
    taxClass: "",
    postcodes: [],
    cities: [],
    compound: false,
    shipping: true,
    published: false,
  });

  const response = await op("tancommerceExportTaxRates", { token: staff });
  expect(response.status).toBe(200);
  expect(exportResult(await response.json())).toMatchObject({ count: 0, csv: header + "\n" });
});

it("uses staff-imported rates for matching checkout tax without inventing a fallback", async () => {
  const csv = `${header}\nUS,CA,94103,San Francisco,8.25,Local tax,1,0,1,`;
  const response = await op("tancommerceImportTaxRateCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(response.status).toBe(200);
  expect(importResult(await response.json())).toMatchObject({ status: "imported", count: 1 });

  const rates = await loadPublishedTaxRateCandidates();
  const input = {
    items: [
      { variantId: "shirt", lineSubtotal: 10_000, taxStatus: "taxable" as const, taxClass: "" },
    ],
    taxClassSlugs: [],
    rates,
    destination: { country: "US", region: "CA", postcode: "94103", city: "San Francisco" },
    priceBasis: "exclusive" as const,
    shipping: { amount: 0, taxClass: { mode: "none" as const } },
  };
  expect(calculateCheckoutTax(input).lines).toMatchObject([
    { netAmount: 10_000, taxAmount: 825, grossAmount: 10_825 },
  ]);
  for (const destination of [
    { country: "US", region: "NY", postcode: "10001", city: "New York" },
    { country: "US", region: "CA", postcode: "94104", city: "San Francisco" },
  ]) {
    expect(matchTaxRates({ rates, destination })).toEqual([]);
    expect(calculateCheckoutTax({ ...input, destination }).lines).toMatchObject([
      { netAmount: 10_000, taxAmount: 0, grossAmount: 10_000 },
    ]);
  }
});

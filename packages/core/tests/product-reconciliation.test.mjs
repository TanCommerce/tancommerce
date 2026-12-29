import { commitDocument } from "@tanstack/cms-core/server";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reconciles an authorized CMS export after a staff product import", async () => {
  const csv =
    "Type,SKU,Name,Published,Regular price,Sale price,TanCommerce currency,MPN,Visibility in catalog,Description,Purchase note,Short description,Is featured?,Tax status,Tax class,Stock,In stock?,Backorders allowed?,Low stock amount,Sold individually?,Allow customer reviews?,Position,TanCommerce slug\n" +
    "simple,MIG-REC-1,Reconciled mug,1,12.34,9.50,USD,00042,visible,Blue,Instructions,Brief,1,taxable,,3,1,notify,2,0,1,4,original-mug\n";
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  expect(await imported.json()).toMatchObject({ result: { imported: 1, errors: [] } });
  const denied = await op("tancommerceExportProductsCsv", { token: viewer });
  expect(denied.status).not.toBe(200);
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["MIG-REC-1"] },
  });
  expect(exported.status, await exported.clone().text()).toBe(200);
  const report = reconcileProductCsv(csv, await exported.json());
  expect(report).toMatchObject({
    reconciled: true,
    blockers: [],
    counts: { expected: 1, matched: 1, missing: 0, different: 0 },
    regularPriceMinorUnits: { expected: { USD: 1234 }, matchedTarget: { USD: 1234 } },
    differences: [],
  });
});

it("rejects invalid SKU selections and omits unrelated products", async () => {
  for (const skus of [[], ["same", "same"], [" spaced "]]) {
    const response = await op("tancommerceExportProductsCsv", { token: staff, input: { skus } });
    expect(response.status).not.toBe(200);
  }
  const missing = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["MISSING"] },
  });
  expect(missing.status).toBe(200);
  expect(await missing.json()).toMatchObject({
    result: { count: 0, unsupported: [], omissions: [] },
  });
  const denied = await op("tancommerceExportProductsCsv", {
    token: viewer,
    input: { skus: ["MISSING"] },
  });
  expect(denied.status).not.toBe(200);
  await commitDocument("product", "sku-selection", { title: "SKU selection", published: true });
  await commitDocument("product_variant", "ambiguous-first", {
    product: "sku-selection",
    sku: "AMBIGUOUS",
    currency: "USD",
    priceCents: 100,
    published: true,
  });
  await expect(
    commitDocument("product_variant", "ambiguous-second", {
      product: "draft-mug",
      sku: "AMBIGUOUS",
      currency: "USD",
      priceCents: 100,
    }),
  ).rejects.toThrow();
  const selected = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["AMBIGUOUS"] },
  });
  expect(selected.status).toBe(200);
  expect(await selected.json()).toMatchObject({ result: { count: 1, unsupported: [] } });
});

const header = "Type,SKU,Name,Published,Regular price,TanCommerce currency\n";
const first = "simple,ONE,First,1,12.34,USD\n";
const second = "simple,TWO,Second,-1,500.00,EUR\n";

function exported(csv, count, overrides = {}) {
  return { result: { csv, count, unsupported: [], omissions: [], ...overrides } };
}

it("compares matched fields and currency totals, and reports missing and extra products", () => {
  const report = reconcileProductCsv(
    header + first + second,
    exported(header + "simple,ONE,First,1,10.00,USD\n" + "simple,EXTRA,Extra,1,3.00,USD\n", 2),
  );
  expect(report).toMatchObject({
    reconciled: false,
    blockers: [],
    counts: { expected: 2, target: 2, matched: 1, missing: 1, different: 1, extra: 1 },
    regularPriceMinorUnits: { expected: { USD: 1234, EUR: 50_000 }, matchedTarget: { USD: 1000 } },
    differences: [
      { expectedRow: 2, fields: ["regularPriceCents"] },
      { expectedRow: 3, fields: ["missing_product"] },
    ],
  });
  expect(JSON.stringify(report)).not.toContain("ONE");
});

it("reconciles multiple batches and rejects duplicates, omissions and incomplete exports", () => {
  const expected = header + first + second;
  const good = [exported(header + first, 1), exported(header + second, 1)];
  expect(reconcileProductCsv(expected, good).reconciled).toBe(true);
  expect(reconcileProductCsv(expected, [...good, good[0]]).blockers).toContain(
    "duplicate_target_sku",
  );
  const blocked = exported(header + first + second, 2, {
    unsupported: [{ productId: "other" }],
    omissions: [{ field: "Images" }],
  });
  expect(reconcileProductCsv(expected, blocked)).toMatchObject({
    reconciled: false,
    blockers: ["target_unsupported_products", "target_omitted_fields"],
  });
  expect(reconcileProductCsv(expected, exported(header + first, 2)).blockers).toContain(
    "target_count_mismatch",
  );
  expect(reconcileProductCsv(header + first, exported(expected, 2))).toMatchObject({
    reconciled: false,
    counts: { extra: 1 },
  });
  expect(reconcileProductCsv(expected, exported("invalid", 0)).blockers).toContain(
    "invalid_target_csv",
  );
  expect(reconcileProductCsv("invalid", good).blockers).toContain("invalid_expected_csv");
  expect(() => reconcileProductCsv(expected, { result: { csv: header } })).toThrow();
});

it("returns distinct CLI outcomes without exposing input on errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tancommerce-reconcile-"));
  const expected = join(directory, "expected.csv");
  const target = join(directory, "target.json");
  const cli = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/reconcile-product-csv.mjs", import.meta.url),
  );
  try {
    await writeFile(expected, header + first);
    await writeFile(target, JSON.stringify(exported(header + first, 1)));
    const args = [cli, "--expected", expected, "--target", target];
    const good = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(good.status).toBe(0);
    expect(JSON.parse(good.stdout).reconciled).toBe(true);
    await writeFile(target, JSON.stringify(exported(header + second, 1)));
    expect(spawnSync(process.execPath, args).status).toBe(1);
    await writeFile(target, "private malformed input");
    const bad = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).not.toContain("private malformed input");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("compares external destinations and ordered grouped product SKUs", () => {
  const csv =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,External URL,Button text,Grouped products\n" +
    "external,EXT,External,1,12,USD,https://merchant.example/item,Visit,\n" +
    'grouped,GROUP,Group,1,,,,,"B, A"\n';
  expect(reconcileProductCsv(csv, exported(csv, 2)).reconciled).toBe(true);
  const changed = csv.replace("/item", "/other").replace('"B, A"', '"A, B"');
  expect(reconcileProductCsv(csv, exported(changed, 2))).toMatchObject({
    reconciled: false,
    counts: { different: 2 },
    differences: [
      { expectedRow: 2, fields: ["externalUrl"] },
      { expectedRow: 3, fields: ["groupedProducts"] },
    ],
  });
});

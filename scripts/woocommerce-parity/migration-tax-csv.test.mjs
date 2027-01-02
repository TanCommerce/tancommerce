import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTaxRateCsv } from "../../packages/core/src/tax-rate-csv.ts";
import { planWooTaxCsv } from "./migration-tax-csv.mjs";

const cli = fileURLToPath(new URL("./migration-tax-csv.mjs", import.meta.url));
function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    taxRates: [
      {
        id: 1,
        country: "US",
        state: "AL",
        postcodes: ["35014", "35036"],
        cities: ["Alpine"],
        rate: "4.2500",
        name: "State Tax",
        priority: 1,
        compound: false,
        shipping: true,
        order: 0,
        class: "standard",
      },
      {
        id: 2,
        country: "",
        state: "",
        postcodes: [],
        cities: [],
        rate: "2.00",
        name: "Reduced",
        priority: 2,
        compound: true,
        shipping: false,
        order: 0,
        class: "reduced-rate",
      },
    ],
  };
}

void test("maps Woo REST rates into the actual TanCommerce CSV parser", () => {
  const plan = planWooTaxCsv(snapshot(), ["reduced-rate"]);
  assert.equal(plan.planned, 2);
  assert.ok(plan.csv);
  const parsed = parseTaxRateCsv(plan.csv, new Set(["reduced-rate"]));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.rows.map(({ row, ...rest }) => rest),
    [
      {
        name: "State Tax",
        country: "US",
        region: "AL",
        postcodes: ["35014", "35036"],
        cities: ["Alpine"],
        rateBps: 425,
        priority: 1,
        compound: false,
        shipping: true,
        taxClass: "",
      },
      {
        name: "Reduced",
        country: "*",
        region: "",
        postcodes: [],
        cities: [],
        rateBps: 200,
        priority: 2,
        compound: true,
        shipping: false,
        taxClass: "reduced-rate",
      },
    ],
  );
  const current = snapshot();
  current.woocommerceVersion = "11.4.2";
  assert.equal(planWooTaxCsv(current, ["reduced-rate"]).csv, plan.csv);
});

void test("rejects ambiguous precedence, precision, locations, classes and spreadsheet formulas", () => {
  const input = snapshot();
  Object.assign(input.taxRates[0], {
    order: 3,
    rate: "4.2510",
    name: "=unsafe",
    postcodes: ["A;B"],
  });
  input.taxRates.push({ ...input.taxRates[1] });
  const plan = planWooTaxCsv(input);
  assert.equal(plan.csv, null);
  assert.ok(plan.diagnostics[0].errors.includes("unsupported_rate_order"));
  assert.ok(plan.diagnostics[0].errors.includes("unsupported_rate_precision"));
  assert.ok(plan.diagnostics[0].errors.includes("unsupported_location_list"));
  assert.ok(plan.diagnostics[1].errors.includes("invalid_or_duplicate_id"));
  assert.ok(plan.diagnostics[1].errors.includes("unknown_target_tax_class"));
  const formula = snapshot();
  formula.taxRates[0].name = "=unsafe";
  assert.equal(planWooTaxCsv(formula, ["reduced-rate"]).csv, null);
});

void test("rejects unpinned versions and exports only complete plans through the CLI", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tancommerce-tax-plan-"));
  try {
    const source = join(dir, "source.json");
    const classes = join(dir, "classes.json");
    await writeFile(source, JSON.stringify(snapshot()));
    await writeFile(classes, JSON.stringify(["reduced-rate"]));
    const success = spawnSync(process.execPath, [cli, source, classes, "--csv"], {
      encoding: "utf8",
    });
    assert.equal(success.status, 0);
    assert.equal(parseTaxRateCsv(success.stdout).rows.length, 2);
    const rejected = spawnSync(process.execPath, [cli, source], { encoding: "utf8" });
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(rejected.stdout).canExport, false);
    assert.doesNotMatch(rejected.stdout, /State Tax|35014/);
    assert.throws(() => planWooTaxCsv({ ...snapshot(), woocommerceVersion: "11.3.2" }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

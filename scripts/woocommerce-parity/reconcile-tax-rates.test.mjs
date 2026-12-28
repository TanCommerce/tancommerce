import assert from "node:assert/strict";
import { test } from "node:test";
import { planWooTaxCsv } from "./migration-tax-csv.mjs";
import { reconcileTaxRates } from "./reconcile-tax-rates.mjs";

function fixture() {
  const rate = {
    id: 1,
    country: "US",
    state: "AL",
    postcodes: ["35014", "35036"],
    cities: [],
    rate: "4.0000",
    name: "State",
    priority: 1,
    compound: false,
    shipping: true,
    order: 0,
    class: "standard",
  };
  return { woocommerceVersion: "11.4.1", taxRates: [rate, { ...rate, id: 2 }] };
}

void test("compares full rate fields as a multiset and ignores location ordering", () => {
  const source = fixture();
  const target = structuredClone(source);
  target.taxRates[0].postcodes.reverse();
  const csv = planWooTaxCsv(target).csv;
  assert.equal(reconcileTaxRates(source, [], { result: { csv, count: 2 } }).reconciled, true);
  target.taxRates.pop();
  const missing = reconcileTaxRates(source, [], { csv: planWooTaxCsv(target).csv, count: 1 });
  assert.deepEqual(missing.counts, { source: 2, target: 1, matched: 1, missing: 1, extra: 0 });
  assert.equal(missing.reconciled, false);
  target.taxRates[0].rate = "5.00";
  const changed = reconcileTaxRates(source, [], { csv: planWooTaxCsv(target).csv, count: 1 });
  assert.deepEqual(changed.counts, { source: 2, target: 1, matched: 0, missing: 2, extra: 1 });
});

void test("fails closed for unmapped sources, malformed exports and incorrect counts", () => {
  const source = fixture();
  const csv = planWooTaxCsv(source).csv;
  assert.deepEqual(reconcileTaxRates(source, [], { csv, count: 3 }).blockers, [
    "target_count_mismatch",
  ]);
  assert.deepEqual(reconcileTaxRates(source, [], { csv: "invalid", count: 2 }).blockers, [
    "invalid_csv",
  ]);
  source.taxRates[0].order = 2;
  assert.deepEqual(reconcileTaxRates(source, [], { csv, count: 2 }).blockers, [
    "unmapped_source_rates",
  ]);
  assert.throws(() => reconcileTaxRates(source, [], {}));
});

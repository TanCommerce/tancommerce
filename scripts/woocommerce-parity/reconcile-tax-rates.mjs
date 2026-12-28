import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseTaxRateCsv } from "../../packages/core/src/tax-rate-csv.ts";
import { planWooTaxCsv } from "./migration-tax-csv.mjs";

function fingerprint({ row: _row, postcodes, cities, ...fields }) {
  return JSON.stringify({
    ...fields,
    postcodes: [...postcodes].sort((left, right) => left.localeCompare(right)),
    cities: [...cities].sort((left, right) => left.localeCompare(right)),
  });
}

/** Compare supplied Woo rates with an authenticated CMS tax-rate export. */
export function reconcileTaxRates(snapshot, knownTaxClasses, response) {
  const plan = planWooTaxCsv(snapshot, knownTaxClasses);
  const target = response?.result ?? response;
  if (typeof target?.csv !== "string" || !Number.isSafeInteger(target.count) || target.count < 0) {
    throw new Error("Expected a CMS tax-rate export response.");
  }
  const report = {
    scope: "tax-rate-csv-fields",
    reconciled: false,
    blockers: [],
    counts: { source: plan.source, target: target.count, matched: 0, missing: 0, extra: 0 },
  };
  if (!plan.csv) {
    report.blockers.push("unmapped_source_rates");
    return report;
  }
  const classes = new Set(knownTaxClasses);
  const expected = parseTaxRateCsv(plan.csv, classes);
  const actual = parseTaxRateCsv(target.csv, classes);
  if (expected.errors.length || actual.errors.length) {
    report.blockers.push("invalid_csv");
    return report;
  }
  if (actual.rows.length !== target.count) {
    report.blockers.push("target_count_mismatch");
    return report;
  }
  const remaining = new Map();
  for (const row of actual.rows) {
    const key = fingerprint(row);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const row of expected.rows) {
    const key = fingerprint(row);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
      report.counts.matched++;
    } else {
      report.counts.missing++;
    }
  }
  report.counts.extra = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  report.reconciled = report.counts.missing === 0 && report.counts.extra === 0;
  return report;
}

async function main() {
  const [source, classes, target, ...rest] = process.argv.slice(2);
  if (!source || !classes || !target || rest.length) {
    throw new Error("Invalid arguments.");
  }
  const files = await Promise.all([source, classes, target].map((path) => readFile(path, "utf8")));
  const report = reconcileTaxRates(...files.map((file) => JSON.parse(file)));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.reconciled) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to reconcile the tax-rate snapshot and CMS export.\n");
    process.exitCode = 2;
  });
}

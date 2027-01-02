import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseTaxRateCsv, serializeTaxRateCsv } from "../../packages/core/src/tax-rate-csv.ts";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);

function basisPoints(value) {
  if (typeof value !== "string" || value.length > 20 || !/^\d+(?:\.\d+)?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  if (fraction.slice(2).replaceAll("0", "")) {
    return null;
  }
  const result = BigInt(whole + fraction.slice(0, 2).padEnd(2, "0"));
  return result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : null;
}

function locations(rate, plural, singular) {
  if (!Object.hasOwn(rate, plural) && !Object.hasOwn(rate, singular)) {
    return null;
  }
  const values = rate[plural] ?? (rate[singular] ? [rate[singular]] : []);
  if (
    !Array.isArray(values) ||
    values.some((value) => typeof value !== "string" || !value.trim() || value.includes(";"))
  ) {
    return null;
  }
  const normalized = values.map((value) => value.trim());
  if (normalized.includes("*")) {
    return normalized.length === 1 ? [] : null;
  }
  return normalized;
}

/** Plan a bounded Woo REST tax-rate import using the existing TanCommerce CSV format. */
export function planWooTaxCsv(snapshot, knownTaxClasses = []) {
  if (
    !supportedReferenceVersions.has(snapshot?.woocommerceVersion) ||
    !Array.isArray(snapshot.taxRates) ||
    !Array.isArray(knownTaxClasses) ||
    knownTaxClasses.some(
      (slug) =>
        typeof slug !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(slug) || slug === "standard",
    )
  ) {
    throw new Error(
      "Expected a WooCommerce 11.4.1 or 11.4.2 tax-rate snapshot and target tax-class slugs.",
    );
  }
  if (snapshot.taxRates.length > 5000) {
    return {
      source: snapshot.taxRates.length,
      planned: 0,
      diagnostics: [{ id: null, errors: ["import_limit_exceeded"] }],
      csv: null,
    };
  }
  const ids = new Map();
  for (const rate of snapshot.taxRates) {
    ids.set(rate?.id, (ids.get(rate?.id) ?? 0) + 1);
  }
  const records = [];
  const diagnostics = [];
  const classes = new Set(knownTaxClasses);
  for (const rate of snapshot.taxRates) {
    const errors = [];
    const id = Number.isSafeInteger(rate?.id) && rate.id > 0 ? rate.id : null;
    const country =
      typeof rate?.country === "string" ? rate.country.trim().toUpperCase() || "*" : null;
    const region = typeof rate?.state === "string" ? rate.state.trim() : null;
    const postcodes = locations(rate ?? {}, "postcodes", "postcode");
    const cities = locations(rate ?? {}, "cities", "city");
    const rateBps = basisPoints(rate?.rate);
    const taxClass = rate?.class === "standard" ? "" : rate?.class;
    if (id === null || ids.get(id) !== 1) {
      errors.push("invalid_or_duplicate_id");
    }
    if (!country || !/^(?:[A-Z]{2}|\*)$/.test(country) || region === null) {
      errors.push("invalid_location");
    }
    if (postcodes === null || cities === null) {
      errors.push("unsupported_location_list");
    }
    if (rateBps === null) {
      errors.push("unsupported_rate_precision");
    }
    if (!Number.isSafeInteger(rate?.priority) || rate.priority < 0) {
      errors.push("invalid_priority");
    }
    if (rate?.order !== 0) {
      errors.push("unsupported_rate_order");
    }
    if (typeof rate?.compound !== "boolean" || typeof rate?.shipping !== "boolean") {
      errors.push("invalid_tax_flags");
    }
    if (typeof rate?.name !== "string" || !rate.name.trim()) {
      errors.push("invalid_name");
    }
    if (typeof taxClass !== "string" || (taxClass !== "" && !classes.has(taxClass))) {
      errors.push("unknown_target_tax_class");
    }
    if (errors.length === 0) {
      const record = {
        name: rate.name.trim(),
        country,
        region,
        postcodes,
        cities,
        rateBps,
        priority: rate.priority,
        compound: rate.compound,
        shipping: rate.shipping,
        taxClass,
      };
      try {
        const parsed = parseTaxRateCsv(serializeTaxRateCsv([record]), classes);
        if (parsed.errors.length || parsed.rows.length !== 1) {
          errors.push("not_representable_in_target_csv");
        } else {
          records.push(record);
        }
      } catch {
        errors.push("not_representable_in_target_csv");
      }
    }
    diagnostics.push({ id, errors });
  }
  let csv = null;
  if (diagnostics.every((entry) => entry.errors.length === 0) && records.length > 0) {
    try {
      csv = serializeTaxRateCsv(records);
      if (parseTaxRateCsv(csv, classes).errors.length) {
        csv = null;
      }
    } catch {
      csv = null;
    }
  }
  return { source: snapshot.taxRates.length, planned: records.length, diagnostics, csv };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 3 || (args[2] && args[2] !== "--csv")) {
    throw new Error("Invalid arguments.");
  }
  const snapshot = JSON.parse(await readFile(args[0], "utf8"));
  const classes = args[1] ? JSON.parse(await readFile(args[1], "utf8")) : [];
  const report = planWooTaxCsv(snapshot, classes);
  if (args[2] === "--csv" && report.csv) {
    process.stdout.write(report.csv);
  } else {
    const { csv, ...summary } = report;
    process.stdout.write(JSON.stringify({ ...summary, canExport: csv !== null }, null, 2) + "\n");
  }
  if (!report.csv) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate the tax-rate snapshot or target classes.\n");
    process.exitCode = 2;
  });
}

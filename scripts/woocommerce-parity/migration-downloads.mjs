import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { digitalDownloadSettingsSchema } from "../../packages/core/src/download-settings.ts";

const record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const identifier = (value, max) =>
  typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim();
const opaqueAsset = (value) =>
  identifier(value, 512) &&
  !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value) &&
  !/[\r\n\0?#]/.test(value);
const count = (value) =>
  Number.isSafeInteger(value) || (typeof value === "string" && /^(?:|-1|0|[1-9]\d*)$/.test(value));

function validRow(row) {
  if (
    !record(row) ||
    Object.keys(row).some((key) => !["kind", "targetId", "assets", "data"].includes(key)) ||
    !["product", "variation"].includes(row.kind) ||
    !identifier(row.targetId, 200) ||
    !record(row.assets) ||
    !Object.entries(row.assets).every(([id, asset]) => identifier(id, 200) && opaqueAsset(asset)) ||
    !record(row.data)
  ) {
    return false;
  }
  const data = row.data;
  return (
    Number.isSafeInteger(data.id) &&
    data.id > 0 &&
    typeof data.virtual === "boolean" &&
    data.downloadable === true &&
    count(data.download_limit) &&
    count(data.download_expiry) &&
    Array.isArray(data.downloads) &&
    data.downloads.length > 0 &&
    data.downloads.length <= 20 &&
    data.downloads.every(
      (file) =>
        record(file) &&
        identifier(file.id, 200) &&
        identifier(file.name, 180) &&
        typeof file.file === "string" &&
        file.file.length > 0,
    )
  );
}

function limit(value, maximum, allowZero = false) {
  // Woo uses a negative limit for unlimited. A zero download limit grants no downloads.
  if (value === "" || value === -1 || value === "-1") {
    return 0;
  }
  const number = Number(value);
  if (allowZero && number === 0) {
    return 0;
  }
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw new Error("unsupported_limit");
  }
  return number;
}

/** Plan private download settings only. Source URLs are never fetched or returned. */
export function planWooDownloads(input) {
  if (
    !record(input) ||
    input.woocommerceVersion !== "11.4.1" ||
    Object.keys(input).some((key) => !["woocommerceVersion", "rows"].includes(key)) ||
    !Array.isArray(input.rows) ||
    input.rows.length < 1 ||
    input.rows.length > 1000
  ) {
    throw new Error("Invalid manifest.");
  }
  const parsed = input;
  const plans = [];
  const diagnostics = [];
  const warnings = [];
  const sources = new Set();
  const targets = new Set();
  for (const [index, value] of parsed.rows.entries()) {
    if (!validRow(value)) {
      diagnostics.push({ row: index + 1, error: "invalid_download_record" });
      continue;
    }
    const { kind, targetId: destination, assets, data } = value;
    const sourceKey = kind + ":" + data.id;
    const targetKey = kind + ":" + destination;
    if (
      (kind === "product" && data.type !== "simple") ||
      sources.has(sourceKey) ||
      targets.has(targetKey)
    ) {
      diagnostics.push({ row: index + 1, error: "unsupported_or_duplicate_product" });
      continue;
    }
    sources.add(sourceKey);
    targets.add(targetKey);
    try {
      const ids = data.downloads.map((file) => file.id);
      if (
        new Set(ids).size !== ids.length ||
        Object.keys(assets).length !== ids.length ||
        ids.some((id) => !Object.hasOwn(assets, id)) ||
        new Set(Object.values(assets)).size !== ids.length
      ) {
        throw new Error("invalid_asset_mapping");
      }
      const settings = digitalDownloadSettingsSchema.parse({
        files: data.downloads.map((file) => ({ assetId: assets[file.id], name: file.name })),
        downloadLimit: limit(data.download_limit, 100_000),
        expiryDays: limit(data.download_expiry, 36_500, true),
      });
      if (settings.downloadLimit > 0) {
        warnings.push({ row: index + 1, warning: "woo_limit_multiplies_by_quantity" });
      }
      if (settings.expiryDays > 0) {
        warnings.push({ row: index + 1, warning: "expiry_start_time_differs" });
      }
      plans.push({
        sourceId: data.id,
        collection: kind === "product" ? "product" : "product_variant",
        targetId: destination,
        fields: {
          virtual: data.virtual,
          downloadFiles: settings.files,
          downloadLimit: settings.downloadLimit,
          downloadExpiryDays: settings.expiryDays,
        },
      });
    } catch {
      diagnostics.push({ row: index + 1, error: "unsupported_settings_or_asset_mapping" });
    }
  }
  return {
    woocommerceVersion: parsed.woocommerceVersion,
    readyForReview: diagnostics.length === 0,
    plans: diagnostics.length ? [] : plans,
    diagnostics,
    warnings: diagnostics.length ? [] : warnings,
  };
}

async function main() {
  const [file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) {
    throw new Error("Expected a protected manifest path.");
  }
  const report = planWooDownloads(JSON.parse(await readFile(file, "utf8")));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.readyForReview) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate the download migration manifest.\n");
    process.exitCode = 2;
  });
}

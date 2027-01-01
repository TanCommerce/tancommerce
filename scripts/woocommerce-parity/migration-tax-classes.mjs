import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { taxClassBundleSchema } from "../../packages/core/src/tax-class-transfer-schema.ts";
import { isAdditionalTaxClassSlug } from "../../packages/core/src/tax-class.ts";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);

/** Plan class transfer using explicit target shipping tax priority for each slug. */
export function planWooTaxClasses(snapshot, priorities) {
  if (
    !supportedReferenceVersions.has(snapshot?.woocommerceVersion) ||
    !Array.isArray(snapshot.taxClasses) ||
    !Array.isArray(priorities)
  ) {
    throw new Error(
      "Expected a WooCommerce 11.4.1 or 11.4.2 tax-class snapshot and priority mappings.",
    );
  }
  const diagnostics = [];
  if (snapshot.taxClasses.length > 500 || priorities.length > 500) {
    return { bundle: null, diagnostics: [{ slug: null, error: "limit_exceeded" }] };
  }
  const orders = new Map();
  for (const entry of priorities) {
    if (
      !isAdditionalTaxClassSlug(entry?.slug) ||
      !Number.isSafeInteger(entry?.order) ||
      entry.order < 0 ||
      orders.has(entry.slug)
    ) {
      diagnostics.push({ slug: null, error: "invalid_or_duplicate_priority" });
    } else {
      orders.set(entry.slug, entry.order);
    }
  }
  const seen = new Set();
  const classes = [];
  for (const entry of snapshot.taxClasses) {
    const slug = isAdditionalTaxClassSlug(entry?.slug) ? entry.slug : null;
    if (
      !slug ||
      seen.has(slug) ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      entry.name.trim().length > 256 ||
      !orders.has(slug)
    ) {
      diagnostics.push({ slug, error: "invalid_duplicate_or_unmapped_class" });
      continue;
    }
    seen.add(slug);
    classes.push({ name: entry.name.trim(), slug, order: orders.get(slug) });
  }
  for (const slug of orders.keys()) {
    if (!seen.has(slug)) {
      diagnostics.push({ slug, error: "unused_priority" });
    }
  }
  const bundle = diagnostics.length
    ? null
    : taxClassBundleSchema.safeParse({ formatVersion: 1, classes });
  if (bundle && !bundle.success) {
    diagnostics.push({ slug: null, error: "invalid_target_bundle" });
  }
  return { bundle: bundle?.success ? bundle.data : null, diagnostics };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length > 3 || (args[2] && args[2] !== "--bundle")) {
    throw new Error("Invalid arguments.");
  }
  const snapshot = JSON.parse(await readFile(args[0], "utf8"));
  const priorities = JSON.parse(await readFile(args[1], "utf8"));
  const result = planWooTaxClasses(snapshot, priorities);
  if (args[2] === "--bundle" && result.bundle) {
    process.stdout.write(JSON.stringify(result.bundle, null, 2) + "\n");
  } else {
    process.stdout.write(
      JSON.stringify(
        { canImport: Boolean(result.bundle), diagnostics: result.diagnostics },
        null,
        2,
      ) + "\n",
    );
  }
  if (!result.bundle) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate tax classes or priority mappings.\n");
    process.exitCode = 2;
  });
}

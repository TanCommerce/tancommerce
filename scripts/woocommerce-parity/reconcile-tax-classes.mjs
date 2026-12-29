import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { taxClassBundleSchema } from "../../packages/core/src/tax-class-transfer-schema.ts";
import { planWooTaxClasses } from "./migration-tax-classes.mjs";

/** Compare the planned classes with a staff export from the target. */
export function reconcileTaxClasses(snapshot, priorities, target) {
  const plan = planWooTaxClasses(snapshot, priorities);
  const parsed = taxClassBundleSchema.safeParse(target);
  if (!plan.bundle || !parsed.success) {
    return { matched: false, issues: [{ error: "invalid_source_plan_or_target" }] };
  }
  const expected = new Map(plan.bundle.classes.map((entry) => [entry.slug, entry]));
  const actual = new Map(parsed.data.classes.map((entry) => [entry.slug, entry]));
  const issues = [];
  for (const [slug, entry] of expected) {
    const other = actual.get(slug);
    if (!other) {
      issues.push({ slug, error: "missing" });
    } else if (other.name !== entry.name || other.order !== entry.order) {
      issues.push({ slug, error: "different" });
    }
  }
  for (const slug of actual.keys()) {
    if (!expected.has(slug)) {
      issues.push({ slug, error: "unexpected" });
    }
  }
  return { matched: issues.length === 0, issues };
}

async function main() {
  if (process.argv.length !== 5) {
    throw new Error("Invalid arguments.");
  }
  const [source, priorities, target] = await Promise.all(
    process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path, "utf8"))),
  );
  const result = reconcileTaxClasses(source, priorities, target);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.matched) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to reconcile tax classes.\n");
    process.exitCode = 2;
  });
}

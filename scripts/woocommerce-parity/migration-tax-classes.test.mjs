import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { planWooTaxClasses } from "./migration-tax-classes.mjs";

void test("requires explicit priorities and produces the target class bundle", () => {
  const snapshot = {
    woocommerceVersion: "11.4.1",
    taxClasses: [{ name: "Reduced", slug: "reduced" }],
  };
  assert.equal(planWooTaxClasses(snapshot, []).bundle, null);
  assert.deepEqual(planWooTaxClasses(snapshot, [{ slug: "reduced", order: 2 }]).bundle, {
    formatVersion: 1,
    classes: [{ name: "Reduced", slug: "reduced", order: 2 }],
  });
  assert.deepEqual(
    planWooTaxClasses({ ...snapshot, woocommerceVersion: "11.4.2" }, [
      { slug: "reduced", order: 2 },
    ]).bundle,
    { formatVersion: 1, classes: [{ name: "Reduced", slug: "reduced", order: 2 }] },
  );
  assert.equal(
    planWooTaxClasses(snapshot, [
      { slug: "reduced", order: 2 },
      { slug: "reduced", order: 3 },
    ]).bundle,
    null,
  );
  assert.equal(
    planWooTaxClasses(
      { ...snapshot, taxClasses: [...snapshot.taxClasses, ...snapshot.taxClasses] },
      [{ slug: "reduced", order: 2 }],
    ).bundle,
    null,
  );
  assert.throws(() => planWooTaxClasses({ ...snapshot, woocommerceVersion: "11.3.2" }, []));
});

void test("reconciles the target class export including extra and changed classes", async () => {
  const { reconcileTaxClasses } = await import("./reconcile-tax-classes.mjs");
  const source = {
    woocommerceVersion: "11.4.1",
    taxClasses: [{ slug: "reduced", name: "Reduced" }],
  };
  const priorities = [{ slug: "reduced", order: 2 }];
  const target = { formatVersion: 1, classes: [{ slug: "reduced", name: "Reduced", order: 2 }] };
  assert.equal(reconcileTaxClasses(source, priorities, target).matched, true);
  assert.deepEqual(
    reconcileTaxClasses(source, priorities, {
      ...target,
      classes: [
        { slug: "reduced", name: "Changed", order: 2 },
        { slug: "extra", name: "Extra", order: 0 },
      ],
    }).issues,
    [
      { slug: "reduced", error: "different" },
      { slug: "extra", error: "unexpected" },
    ],
  );
});

void test("exports and reconciles classes through the migration commands", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tc-class-migration-"));
  try {
    const source = join(directory, "source.json");
    const priorities = join(directory, "priorities.json");
    const target = join(directory, "target.json");
    await writeFile(
      source,
      JSON.stringify({
        woocommerceVersion: "11.4.1",
        taxClasses: [{ slug: "reduced", name: "Reduced" }],
      }),
    );
    await writeFile(priorities, JSON.stringify([{ slug: "reduced", order: 2 }]));
    const planner = fileURLToPath(new URL("./migration-tax-classes.mjs", import.meta.url));
    const reconciler = fileURLToPath(new URL("./reconcile-tax-classes.mjs", import.meta.url));
    const planned = spawnSync(process.execPath, [planner, source, priorities, "--bundle"], {
      encoding: "utf8",
    });
    assert.equal(planned.status, 0, planned.stderr);
    await writeFile(target, planned.stdout);
    const matched = spawnSync(process.execPath, [reconciler, source, priorities, target], {
      encoding: "utf8",
    });
    assert.equal(matched.status, 0, matched.stderr);
    await writeFile(target, JSON.stringify({ formatVersion: 1, classes: [] }));
    const missing = spawnSync(process.execPath, [reconciler, source, priorities, target], {
      encoding: "utf8",
    });
    assert.equal(missing.status, 1);
    assert.deepEqual(JSON.parse(missing.stdout).issues, [{ slug: "reduced", error: "missing" }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

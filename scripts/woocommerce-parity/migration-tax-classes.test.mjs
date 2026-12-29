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

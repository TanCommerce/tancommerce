import assert from "node:assert/strict";
import { test } from "node:test";
import { planWooAddOnCsv } from "./migration-addon-csv.mjs";

const options = {
  woocommerceVersion: "11.4.1",
  currency: "USD",
  mappings: [{ sourceProductId: 12, productId: "destination-product", excludeGlobal: true }],
};
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
const cell = JSON.stringify([{ name: "Engraving", type: "custom_text", max: "20" }]);
const csv = (value = cell, type = "simple") =>
  `ID,Type,Meta: _product_addons\n12,${type},${quote(value)}`;

void test("previews disabled product groups with explicit destination and global policy", () => {
  const plan = planWooAddOnCsv(csv(), options);
  assert.equal(plan.readyForReview, true);
  assert.deepEqual(plan.groups[0], {
    id: "woo-product-addons-12",
    name: "WooCommerce product 12 add-ons",
    scope: "product",
    productId: "destination-product",
    excludeGlobal: true,
    enabled: false,
    position: 0,
    categoryIds: [],
    fields: [
      {
        key: "woo-index-1",
        label: "Engraving",
        type: "text",
        format: "short",
        titleStyle: "label",
        required: false,
        restriction: "any",
        maxLength: 20,
      },
    ],
  });
});

void test("rejects missing mappings, duplicate rows, unsupported metadata and variation targets", () => {
  for (const input of [csv("not JSON"), csv(""), csv(cell, "variation"), csv() + "\n12,simple,"]) {
    const plan = planWooAddOnCsv(input, options);
    assert.equal(plan.readyForReview, false);
    assert.deepEqual(plan.groups, []);
  }
  assert.equal(planWooAddOnCsv(csv(), { ...options, mappings: [] }).readyForReview, false);
  assert.throws(() =>
    planWooAddOnCsv(csv(), { ...options, mappings: [...options.mappings, ...options.mappings] }),
  );
  assert.throws(() => planWooAddOnCsv("ID,Type\n12,simple", options));
});

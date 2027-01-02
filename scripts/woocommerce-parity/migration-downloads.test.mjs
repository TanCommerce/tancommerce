import assert from "node:assert/strict";
import test from "node:test";
import { planWooDownloads } from "./migration-downloads.mjs";

const row = {
  kind: "product",
  targetId: "book",
  assets: { file1: "private-asset-1" },
  data: {
    id: 12,
    type: "simple",
    virtual: false,
    downloadable: true,
    downloads: [
      { id: "file1", name: "Book.pdf", file: "https://secret.example/file?token=secret" },
    ],
    download_limit: -1,
    download_expiry: 30,
  },
};
const plan = (...rows) => planWooDownloads({ woocommerceVersion: "11.4.1", rows });

void test("preserves bounded 11.4.2 product download settings and reports the source version", () => {
  const report = planWooDownloads({ woocommerceVersion: "11.4.2", rows: [row] });
  assert.equal(report.readyForReview, true);
  assert.equal(report.woocommerceVersion, "11.4.2");
  assert.deepEqual(report.plans[0].fields.downloadFiles, [
    { assetId: "private-asset-1", name: "Book.pdf" },
  ]);
  assert.ok(!JSON.stringify(report).includes("secret.example"));
});

void test("maps private assets while preserving physical shipping and limits", () => {
  const report = plan(row);
  assert.equal(report.readyForReview, true);
  assert.deepEqual(report.plans[0].fields, {
    virtual: false,
    downloadFiles: [{ assetId: "private-asset-1", name: "Book.pdf" }],
    downloadLimit: 0,
    downloadLimitPerUnit: true,
    downloadExpiryDays: 30,
  });
  assert.ok(!JSON.stringify(report).includes("secret"));
  assert.deepEqual(report.warnings, [{ row: 1, warning: "expiry_start_time_differs" }]);
  const variation = plan({
    ...row,
    kind: "variation",
    targetId: "variant",
    data: { ...row.data, virtual: true, download_limit: "5", download_expiry: "" },
  });
  assert.equal(variation.plans[0].collection, "product_variant");
  assert.equal(variation.plans[0].fields.downloadLimit, 5);
  assert.equal(variation.plans[0].fields.downloadExpiryDays, 0);
  assert.equal(variation.plans[0].fields.downloadLimitPerUnit, true);
  assert.deepEqual(variation.warnings, []);
  assert.equal(plan({ ...row, data: { ...row.data, download_expiry: 0 } }).readyForReview, true);
});

void test("rejects missing, duplicate, public and ambiguous mappings without partial output", () => {
  for (const bad of [
    { ...row, assets: {} },
    { ...row, assets: { file1: "https://public.example/file" } },
    { ...row, data: { ...row.data, download_limit: 0 } },
    { ...row, data: { ...row.data, download_expiry: -2 } },
    { ...row, data: { ...row.data, type: "variable" } },
    { ...row, data: { ...row.data, downloads: [...row.data.downloads, ...row.data.downloads] } },
  ]) {
    const report = plan(row, bad);
    assert.equal(report.readyForReview, false);
    assert.deepEqual(report.plans, []);
    assert.ok(!JSON.stringify(report).includes("secret.example"));
  }
  assert.equal(plan(row, row).readyForReview, false);
  assert.throws(() => planWooDownloads({ woocommerceVersion: "11.3.2", rows: [row] }));
});

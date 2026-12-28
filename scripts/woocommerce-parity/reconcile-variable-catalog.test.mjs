import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  variableCatalogImportedId,
  variableCatalogProductDocument,
  variableCatalogVariantDocument,
} from "../../packages/core/src/variable-catalog-import-ops.ts";
import { planWooVariableCatalog } from "./migration-variable-catalog.mjs";
import { reconcileVariableCatalog } from "./reconcile-variable-catalog.mjs";

async function fixture() {
  const input = JSON.parse(
    await readFile(new URL("./fixtures/variable-catalog.json", import.meta.url), "utf8"),
  );
  const plan = planWooVariableCatalog(input.source, input.mappings, input.options);
  const product = plan.request.products[0];
  const productId = variableCatalogImportedId(input.options.sourceKey, "product", product.sourceId);
  return {
    ...input,
    targets: {
      evidenceRef: "host-observation-1",
      observedAt: "2026-12-28T00:00:00.000Z",
      attributes: input.mappings[0].attributes.map((binding) => ({
        id: binding.targetAttributeId,
        name: binding.sourceName,
        published: true,
      })),
      terms: input.mappings[0].attributes.flatMap((binding) =>
        binding.terms.map((term) => ({
          id: term.targetTermId,
          name: term.option,
          attribute: binding.targetAttributeId,
          published: true,
        })),
      ),
      products: [
        {
          sourceId: product.sourceId,
          productId,
          document: variableCatalogProductDocument(product),
          variants: product.variants.map((variant) => ({
            sourceId: variant.sourceId,
            variantId: variableCatalogImportedId(
              input.options.sourceKey,
              "variant",
              variant.sourceId,
            ),
            document: variableCatalogVariantDocument(variant, productId),
          })),
        },
      ],
    },
  };
}

void test("reconciles the exact mapped product and variation set without authorizing cutover", async () => {
  const report = reconcileVariableCatalog(await fixture());
  assert.equal(report.reconciled, true);
  assert.equal(report.canCutOver, false);
  assert.deepEqual(report.counts, {
    products: 1,
    variants: 2,
    matchedProducts: 1,
    matchedVariants: 2,
  });
});

void test("blocks missing, altered, duplicate and unsupported target observations", async () => {
  for (const change of [
    (f) => (f.targets.evidenceRef = ""),
    (f) => (f.targets.terms[0].attribute = "size"),
    (f) => (f.targets.attributes[0].published = false),
    (f) => (f.targets.products[0].document.published = false),
    (f) => (f.targets.products[0].document.categories = ["other"]),
    (f) => (f.targets.products[0].document.defaultVariationTerms = ["red"]),
    (f) => (f.targets.products[0].variants[0].document.priceCents = 1),
    (f) => (f.targets.products[0].variants[0].document.saleStartsOn = "2026-01-01"),
    (f) => (f.targets.products[0].variants[0].document.shippingClass = "other"),
    (f) => f.targets.products[0].variants.pop(),
    (f) => f.targets.products[0].variants.push(structuredClone(f.targets.products[0].variants[0])),
    (f) => f.targets.products.push(structuredClone(f.targets.products[0])),
  ]) {
    const input = await fixture();
    change(input);
    assert.equal(reconcileVariableCatalog(input).reconciled, false);
  }
});

void test("reconciles mapped defaults and rejects a changed selection", async () => {
  const input = await fixture();
  input.source.products[0].default_attributes = [{ id: 1, name: "Color", option: "Red" }];
  input.targets.products[0].document.defaultVariationTerms = ["red"];
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].document.defaultVariationTerms = ["blue"];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("compares variation MPNs without numeric coercion", async () => {
  const input = await fixture();
  input.source.variations[0].data.mpn = "0000123400";
  input.targets.products[0].variants[0].document.mpn = "0000123400";
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].variants[0].document.mpn = 123_400;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("compares parent SKUs and rejects unexpected target identifiers", async () => {
  const input = await fixture();
  input.targets.products[0].document.sku = "UNEXPECTED";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  input.source.products[0].sku = "SHIRT-PARENT";
  input.targets.products[0].document.sku = "SHIRT-PARENT";
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].document.sku = "CHANGED";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

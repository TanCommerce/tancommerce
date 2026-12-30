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

async function fixture(change = () => {}) {
  const input = JSON.parse(
    await readFile(new URL("./fixtures/variable-catalog.json", import.meta.url), "utf8"),
  );
  change(input);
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

void test("compares scheduled variation dates and blocks unexpected schedules", async () => {
  const input = await fixture();
  const source = input.source.variations[0].data;
  const target = input.targets.products[0].variants[0].document;
  target.saleStartsOn = "2026-03-08";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  input.options.timeZone = "UTC";
  Object.assign(source, {
    date_on_sale_from: "2026-03-08T00:00:00",
    date_on_sale_from_gmt: "2026-03-08T00:00:00",
  });
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  target.saleStartsOn = "2026-03-09";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("checks descriptive values and their published ownership", async () => {
  const input = await fixture();
  input.source.products[0].attributes.push({
    id: 3,
    name: "Material",
    visible: true,
    variation: false,
    options: ["Cotton"],
  });
  input.mappings[0].attributes.push({
    sourceAttributeId: 3,
    sourceName: "Material",
    targetAttributeId: "material",
    terms: [{ option: "Cotton", targetTermId: "cotton" }],
  });
  input.targets.attributes.push({ id: "material", name: "Material", published: true });
  input.targets.terms.push({
    id: "cotton",
    name: "Cotton",
    attribute: "material",
    published: true,
  });
  input.targets.products[0].document.descriptiveAttributeTerms = ["cotton"];
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].document.descriptiveAttributeTerms = [];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  input.targets.products[0].document.descriptiveAttributeTerms = ["cotton"];
  input.targets.terms.at(-1).published = false;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("compares explicit low-stock overrides and detects changed values", async () => {
  const input = await fixture((snapshot) => {
    snapshot.source.products[0].low_stock_amount = 4;
    snapshot.source.variations[0].data.low_stock_amount = 0;
  });
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].variants[0].document.lowStockAmount = 1;
  assert.ok(reconcileVariableCatalog(input).blockers.includes("variant_mismatch"));
  input.targets.products[0].document.lowStockAmountOverride.amount = 5;
  assert.ok(reconcileVariableCatalog(input).blockers.includes("product_mismatch"));
});

void test("compares variation GTINs and rejects unexpected target values", async () => {
  const input = await fixture();
  input.source.variations[0].data.global_unique_id = "00012345678905";
  input.targets.products[0].variants[0].document.gtin = "00012345678905";
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].variants[0].document.gtin = "12345678";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("reconciles ordered parent and variation media and rejects unexpected images", async () => {
  const input = await fixture((f) => {
    f.source.imageMappings = [
      {
        sourceId: 1,
        sourceUrl: "https://shop.example/front.jpg",
        targetPath: "/api/media/front.jpg",
      },
      {
        sourceId: 2,
        sourceUrl: "https://shop.example/back.jpg",
        targetPath: "/api/media/back.jpg",
      },
    ];
    f.source.products[0].images = [
      { id: 1, src: "https://shop.example/front.jpg" },
      { id: 2, src: "https://shop.example/back.jpg" },
    ];
    f.source.variations[0].data.image = { id: 2, src: "https://shop.example/back.jpg" };
  });
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  const product = input.targets.products[0];
  product.document.galleryImages[0].image = "/api/media/changed.jpg";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  product.document.galleryImages[0].image = "/api/media/back.jpg";
  product.variants[1].document.image = "/api/media/unexpected.jpg";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("reconciles category and tag identities and rejects unexpected taxonomy", async () => {
  const input = await fixture((f) => {
    f.source.categoryMappings = [
      {
        sourceId: 1,
        sourceName: "Clothing",
        sourceSlug: "clothing",
        targetId: "clothing",
        path: ["Clothing"],
      },
    ];
    f.source.tagMappings = [
      {
        sourceId: 2,
        sourceName: "Summer",
        sourceSlug: "summer",
        targetId: "summer",
        targetName: "Summer",
      },
    ];
    f.source.products[0].categories = [{ id: 1, name: "Clothing", slug: "clothing" }];
    f.source.products[0].tags = [{ id: 2, name: "Summer", slug: "summer" }];
  });
  input.targets.categories = [{ id: "clothing", name: "Clothing", published: true }];
  input.targets.tags = [{ id: "summer", name: "Summer", published: true }];
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.tags[0].published = false;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  input.targets.tags[0].published = true;
  input.targets.products[0].document.categories = ["other"];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  input.targets.products[0].document.categories = ["clothing"];
  input.targets.products[0].document.tags = [];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("reconciles measurements against observed target units and rejects unverified units", async () => {
  const input = await fixture((f) => {
    f.source.weightUnit = "lbs";
    f.source.dimensionUnit = "in";
    for (const row of [...f.source.products, ...f.source.variations.map((item) => item.data)]) {
      row.weight = "2";
      row.dimensions = { length: "1", width: "", height: "2" };
    }
  });
  input.targets.measurementUnits = { weight: "kg", dimension: "cm" };
  for (const doc of [
    input.targets.products[0].document,
    ...input.targets.products[0].variants.map((v) => v.document),
  ]) {
    Object.assign(doc, { weight: "0.907185", length: "2.54", width: "", height: "5.08" });
  }
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].variants[0].document.weight = "2";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  delete input.targets.measurementUnits;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("verifies shipping class identity and publication during reconciliation", async () => {
  const input = await fixture((f) => {
    f.source.shippingClassMappings = [
      { sourceId: 4, sourceSlug: "bulky", targetId: "bulky", targetName: "Bulky" },
    ];
    for (const row of [...f.source.products, ...f.source.variations.map((item) => item.data)]) {
      Object.assign(row, { shipping_class: "bulky", shipping_class_id: 4 });
    }
  });
  input.targets.shippingClasses = [{ id: "bulky", name: "Bulky", published: true }];
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.shippingClasses[0].published = false;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("rejects unexpected recommendation links in observed products", async () => {
  const input = await fixture();
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].document.upsells = ["unexpected-product"];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  delete input.targets.products[0].document.upsells;
  input.targets.products[0].document.crossSells = ["unexpected-product"];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("reconciles ordered variable recommendations against actual target identities", async () => {
  const input = await fixture();
  const second = structuredClone(input.source.products[0]);
  Object.assign(second, { id: 20, slug: "shirt-two", sku: "SHIRT-TWO", variations: [21, 22] });
  input.source.products.push(second);
  input.mappings.push({ ...structuredClone(input.mappings[0]), sourceProductId: 20 });
  for (const [index, variation] of structuredClone(input.source.variations).entries()) {
    variation.parentId = 20;
    variation.data.id = 21 + index;
    variation.data.sku += "-TWO";
    input.source.variations.push(variation);
  }
  Object.assign(input.source.products[0], { upsell_ids: [20], cross_sell_ids: [] });
  Object.assign(second, { upsell_ids: [], cross_sell_ids: [10] });
  const plan = planWooVariableCatalog(input.source, input.mappings, input.options);
  input.targets.products = plan.request.products.map((product) => {
    const productId = variableCatalogImportedId(
      input.options.sourceKey,
      "product",
      product.sourceId,
    );
    return {
      sourceId: product.sourceId,
      productId,
      document: variableCatalogProductDocument(product, input.options.sourceKey),
      variants: product.variants.map((variant) => ({
        sourceId: variant.sourceId,
        variantId: variableCatalogImportedId(input.options.sourceKey, "variant", variant.sourceId),
        document: variableCatalogVariantDocument(variant, productId),
      })),
    };
  });
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.products[0].document.upsells = [input.targets.products[0].productId];
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

void test("verifies the observed simple target identity, publication and SKU", async () => {
  const input = await fixture();
  input.source.linkedProducts = [
    { id: 30, type: "simple", status: "publish", sku: "SIMPLE", targetProductId: "simple-target" },
  ];
  input.source.products[0].upsell_ids = [30];
  input.targets.products[0].document.upsells = ["simple-target"];
  input.targets.linkedProducts = [
    {
      sourceId: 30,
      productId: "simple-target",
      document: { productType: "simple", published: true },
      variants: [{ document: { product: "simple-target", sku: "SIMPLE", published: true } }],
    },
  ];
  assert.equal(reconcileVariableCatalog(input).reconciled, true);
  input.targets.linkedProducts[0].variants[0].document.sku = "CHANGED";
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
  delete input.targets.linkedProducts;
  assert.equal(reconcileVariableCatalog(input).reconciled, false);
});

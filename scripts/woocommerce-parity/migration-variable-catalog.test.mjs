import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { planWooVariableCatalog } from "./migration-variable-catalog.mjs";

async function fixture() {
  return JSON.parse(
    await readFile(new URL("./fixtures/variable-catalog.json", import.meta.url), "utf8"),
  );
}

void test("maps exact and wildcard variations to native attribute identities and prices", async () => {
  const { source, mappings, options } = await fixture();
  const plan = planWooVariableCatalog(source, mappings, options);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.apply, false);
  const product = plan.request.products[0];
  assert.deepEqual(product.attributeBindings, [
    { attributeId: "color", termIds: ["blue", "red"] },
    { attributeId: "size", termIds: ["large"] },
  ]);
  assert.deepEqual(product.variants[0].termIds, ["large", "red"]);
  assert.equal(product.variants[0].priceCents, 1200);
  assert.equal(product.variants[0].salePriceCents, 1000);
  assert.deepEqual(product.variants[1].anyAttributeIds, ["color"]);
  assert.equal(product.variants[1].inventory, 0);
});

void test("reports the reviewed 11.4.2 source version for variable catalogs", async () => {
  const { source, mappings, options } = await fixture();
  source.woocommerceVersion = "11.4.2";
  const plan = planWooVariableCatalog(source, mappings, options);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.ok(plan.request);
});

void test("blocks incomplete mappings, unsupported fields and malformed source relationships", async () => {
  for (const change of [
    (f) => f.mappings[0].attributes[0].terms.pop(),
    (f) => (f.source.variations[0].data.attributes[0].option = "Unknown"),
    (f) => (f.source.variations[0].data.manage_stock = "parent"),
    (f) => (f.source.variations[0].data.date_on_sale_from = "2026-01-01T00:00:00"),
    (f) => (f.source.variations[0].data.image = { id: 2, src: "https://example.test/image" }),
    (f) => (f.source.products[0].default_attributes = [{ id: 1, name: "Color", option: "Green" }]),
    (f) =>
      (f.source.products[0].default_attributes = [
        { id: 1, name: "Color", option: "Red" },
        { id: 1, name: "Color", option: "Blue" },
      ]),
    (f) => (f.source.products[0].sku = " SHIRT"),
    (f) => (f.source.products[0].sku = "SHIRT-RED"),
    (f) => (f.source.products[0].stock_status = "outofstock"),
    (f) => (f.source.products[0].regular_price = 0),
    (f) => (f.source.variations[0].parentId = 99),
    (f) => f.source.variations.push(structuredClone(f.source.variations[0])),
    (f) => (f.source.variations[0].data.sale_price = "99.00"),
  ]) {
    const f = await fixture();
    change(f);
    const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
    assert.equal(plan.request, null);
    assert.ok(plan.diagnostics.length);
  }
});

void test("maps partial and complete Woo default selections to assigned terms", async () => {
  const f = await fixture();
  f.source.products[0].default_attributes = [{ id: 1, name: "Color", option: "Red" }];
  assert.deepEqual(
    planWooVariableCatalog(f.source, f.mappings, f.options).request.products[0].defaultTermIds,
    ["red"],
  );
  f.source.products[0].default_attributes.push({ id: 2, name: "Size", option: "Large" });
  assert.deepEqual(
    planWooVariableCatalog(f.source, f.mappings, f.options).request.products[0].defaultTermIds,
    ["large", "red"],
  );
});

void test("requires the pinned version and explicit exclusive currency precision", async () => {
  const f = await fixture();
  f.options.priceBasis = "inclusive";
  assert.throws(() => planWooVariableCatalog(f.source, f.mappings, f.options));
  f.options.priceBasis = "exclusive";
  f.source.currencyDecimals.USD = 0;
  assert.throws(() => planWooVariableCatalog(f.source, f.mappings, f.options));
  f.source.currencyDecimals.USD = 2;
  f.source.woocommerceVersion = "11.3.2";
  assert.throws(() => planWooVariableCatalog(f.source, f.mappings, f.options));
});

void test("maps parent-managed and independently managed variations without copying stock", async () => {
  const f = await fixture();
  Object.assign(f.source.products[0], {
    manage_stock: true,
    stock_quantity: 3,
    backorders: "notify",
  });
  Object.assign(f.source.variations[0].data, {
    manage_stock: "parent",
    stock_quantity: 3,
    backorders: "notify",
  });
  Object.assign(f.source.variations[1].data, { manage_stock: true, stock_quantity: 5 });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].sharedStock, { quantity: 3, backorders: "notify" });
  const shared = plan.request.products[0].variants[0];
  assert.equal(shared.stockSource, "product");
  assert.equal(shared.trackInventory, false);
  assert.equal(shared.inventory, 0);
  assert.equal(shared.backorders, "no");
  assert.equal(plan.request.products[0].variants[1].inventory, 5);
  assert.equal(plan.request.products[0].variants[1].stockSource, undefined);
  f.source.variations[0].data.stock_quantity = 4;
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
  f.source.variations[0].data.stock_quantity = 3;
  f.source.variations[0].data.manage_stock = false;
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
});

void test("preserves variation MPN text and rejects numeric or malformed values", async () => {
  const f = await fixture();
  f.source.variations[0].data.mpn = "0000123400";
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.equal(plan.request.products[0].variants[0].mpn, "0000123400");
  for (const value of [123_400, " 0000123400", "x".repeat(201)]) {
    f.source.variations[0].data.mpn = value;
    assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
  }
});

void test("preserves parent SKUs and rejects malformed or conflicting identifiers", async () => {
  const f = await fixture();
  f.source.products[0].sku = "SHIRT-PARENT";
  assert.equal(
    planWooVariableCatalog(f.source, f.mappings, f.options).request.products[0].sku,
    "SHIRT-PARENT",
  );
  for (const sku of ["SHIRT-ANY", "x".repeat(201), " SHIRT-PARENT", null]) {
    f.source.products[0].sku = sku;
    assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
  }
});

void test("maps whole-day variation sale schedules using verified store and GMT dates", async () => {
  const f = await fixture();
  f.options.timeZone = "America/New_York";
  Object.assign(f.source.variations[0].data, {
    date_on_sale_from: "2026-03-08T00:00:00",
    date_on_sale_from_gmt: "2026-03-08T05:00:00",
    date_on_sale_to: "2026-03-08T23:59:59",
    date_on_sale_to_gmt: "2026-03-09T03:59:59",
  });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.saleTimeZone, "America/New_York");
  assert.equal(plan.request.products[0].variants[0].saleStartsOn, "2026-03-08");
  assert.equal(plan.request.products[0].variants[0].saleEndsOn, "2026-03-08");
  for (const change of [
    (input) => (input.options.timeZone = "UTC"),
    (input) => (input.options.timeZone = undefined),
    (input) => (input.source.variations[0].data.date_on_sale_from = "2026-03-08T01:00:00"),
    (input) => (input.source.variations[0].data.date_on_sale_to_gmt = null),
    (input) => (input.source.variations[0].data.sale_price = ""),
  ]) {
    const copy = structuredClone(f);
    change(copy);
    assert.equal(planWooVariableCatalog(copy.source, copy.mappings, copy.options).request, null);
  }
});

void test("maps visible descriptive attributes separately from variation choices", async () => {
  const f = await fixture();
  f.source.products[0].attributes.push({
    id: 3,
    name: "Material",
    visible: true,
    variation: false,
    options: ["Cotton"],
  });
  f.mappings[0].attributes.push({
    sourceAttributeId: 3,
    sourceName: "Material",
    targetAttributeId: "material",
    terms: [{ option: "Cotton", targetTermId: "cotton" }],
  });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  const product = plan.request.products[0];
  assert.deepEqual(product.descriptiveBindings, [{ attributeId: "material", termIds: ["cotton"] }]);
  assert.equal(product.termIds.includes("cotton"), false);
  assert.equal(product.attributeBindings.length, 2);
  f.source.products[0].default_attributes = [{ id: 3, name: "Material", option: "Cotton" }];
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
});

void test("maps parent and variation low-stock overrides including zero", async () => {
  const { source, mappings, options } = await fixture();
  source.products[0].low_stock_amount = 4;
  source.variations[0].data.low_stock_amount = 0;
  const plan = planWooVariableCatalog(source, mappings, options);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].lowStockAmount, 4);
  assert.equal(plan.request.products[0].variants[0].lowStockAmount, 0);
  assert.equal(plan.request.products[0].variants[1].lowStockAmount, undefined);
  source.variations[0].data.low_stock_amount = -1;
  assert.equal(planWooVariableCatalog(source, mappings, options).request, null);
});

void test("maps numeric variation GTINs and rejects duplicates and unsupported formats", async () => {
  const f = await fixture();
  f.source.variations[0].data.global_unique_id = "00012345678905";
  assert.equal(
    planWooVariableCatalog(f.source, f.mappings, f.options).request.products[0].variants[0].gtin,
    "00012345678905",
  );
  f.source.variations[1].data.global_unique_id = "00012345678905";
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
  delete f.source.variations[1].data.global_unique_id;
  for (const value of [12_345_678_905, "ABC123", " 00012345678905"]) {
    f.source.variations[0].data.global_unique_id = value;
    assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
  }
});

void test("preserves validated parent and variation customs data", async () => {
  const f = await fixture();
  Object.assign(f.source.products[0], {
    customs_commodity_code: "0012.34",
    customs_country_of_origin: "ng",
    customs_description: "Cotton shirt",
  });
  Object.assign(f.source.variations[0].data, {
    customs_commodity_code: "00123456",
    customs_country_of_origin: "gb",
    customs_description: "Red shirt",
  });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].customsCommodityCode, "001234");
  assert.equal(plan.request.products[0].customsCountryOfOrigin, "NG");
  assert.equal(plan.request.products[0].variants[0].customsCountryOfOrigin, "GB");
  f.source.variations[0].data.customs_description = "<invalid>";
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
});

void test("maps reviewed parent galleries and variation images without fetching source URLs", async () => {
  const f = await fixture();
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
      sourceAlt: "Back",
      targetAltVerified: true,
    },
  ];
  f.source.products[0].images = [
    { id: 2, src: "https://shop.example/back.jpg", alt: "Back", position: 1 },
    { id: 1, src: "https://shop.example/front.jpg", position: 0 },
  ];
  f.source.variations[0].data.image = { id: 2, src: "https://shop.example/back.jpg", alt: "Back" };
  f.source.variations[1].data.image = null;
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].images, [
    "/api/media/front.jpg",
    "/api/media/back.jpg",
  ]);
  assert.deepEqual(plan.request.products[0].variants[0].images, ["/api/media/back.jpg"]);
  assert.deepEqual(plan.request.products[0].variants[1].images, []);
  for (const change of [
    (x) => (x.source.variations[0].data.image.alt = "Changed"),
    (x) => (x.source.products[0].images[0].src = "https://other.example/back.jpg"),
    (x) => (x.source.products[0].images[0].position = 0),
    (x) => (x.source.variations[0].data.image.id = 99),
  ]) {
    const copy = structuredClone(f);
    change(copy);
    assert.equal(planWooVariableCatalog(copy.source, copy.mappings, copy.options).request, null);
  }
});

void test("maps reviewed variable product taxonomy to explicit target identities", async () => {
  const f = await fixture();
  f.source.categoryMappings = [
    {
      sourceId: 1,
      sourceName: "Clothing",
      sourceSlug: "clothing",
      targetId: "clothing",
      path: ["Clothing"],
    },
    {
      sourceId: 2,
      sourceName: "Shirts",
      sourceSlug: "shirts",
      targetId: "shirts",
      path: ["Clothing", "Shirts"],
    },
  ];
  f.source.tagMappings = [
    {
      sourceId: 3,
      sourceName: "Summer",
      sourceSlug: "summer",
      targetId: "summer",
      targetName: "Summer",
    },
  ];
  f.source.products[0].categories = [{ id: 2, name: "Shirts", slug: "shirts" }];
  f.source.products[0].tags = [{ id: 3, name: "Summer", slug: "summer" }];
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].categories, [
    { id: "shirts", path: ["Clothing", "Shirts"] },
  ]);
  assert.deepEqual(plan.request.products[0].tags, [{ id: "summer", path: ["Summer"] }]);
  for (const change of [
    (x) => (x.source.categoryMappings[1].targetId = "../bad"),
    (x) => (x.source.products[0].categories[0].slug = "changed"),
    (x) => (x.source.tagMappings[0].targetId = ""),
    (x) => x.source.products[0].tags.push({ id: 3, name: "Summer", slug: "summer" }),
  ]) {
    const copy = structuredClone(f);
    change(copy);
    assert.equal(planWooVariableCatalog(copy.source, copy.mappings, copy.options).request, null);
  }
});

void test("maps parent and variation measurements with explicit source units", async () => {
  const f = await fixture();
  f.source.weightUnit = "lbs";
  f.source.dimensionUnit = "in";
  for (const row of [...f.source.products, ...f.source.variations.map((item) => item.data)]) {
    row.weight = "2";
    row.dimensions = { length: "3", width: "", height: "1" };
  }
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.measurementUnits, { weight: "lbs", dimension: "in" });
  assert.deepEqual(plan.request.products[0].measurements, {
    weight: "2",
    length: "3",
    width: "",
    height: "1",
  });
  assert.deepEqual(
    plan.request.products[0].variants[0].measurements,
    plan.request.products[0].measurements,
  );
  for (const change of [
    (x) => delete x.source.weightUnit,
    (x) => delete x.source.variations[0].data.weight,
    (x) => (x.source.variations[0].data.dimensions.width = "-1"),
    (x) => delete x.source.products[0].dimensions.height,
  ]) {
    const copy = structuredClone(f);
    change(copy);
    assert.equal(planWooVariableCatalog(copy.source, copy.mappings, copy.options).request, null);
  }
});

void test("maps reviewed shipping classes and preserves variation inheritance", async () => {
  const f = await fixture();
  f.source.shippingClassMappings = [
    { sourceId: 4, sourceSlug: "bulky", targetId: "bulky", targetName: "Bulky" },
  ];
  for (const row of [...f.source.products, ...f.source.variations.map((item) => item.data)]) {
    Object.assign(row, { shipping_class: "", shipping_class_id: 0 });
  }
  Object.assign(f.source.products[0], { shipping_class: "bulky", shipping_class_id: 4 });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].shippingClass, { id: "bulky", name: "Bulky" });
  assert.equal(plan.request.products[0].variants[0].shippingClass, null);
  f.source.variations[0].data.shipping_class_id = 4;
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
});

void test("maps ordered recommendations between variable parents and rejects incomplete references", async () => {
  const f = await fixture();
  const second = structuredClone(f.source.products[0]);
  second.id = 20;
  second.slug = "shirt-two";
  second.sku = "SHIRT-TWO";
  second.variations = [21, 22];
  f.source.products.push(second);
  f.mappings.push({ ...structuredClone(f.mappings[0]), sourceProductId: 20 });
  for (const [index, entry] of structuredClone(f.source.variations).entries()) {
    entry.parentId = 20;
    entry.data.id = 21 + index;
    entry.data.sku += "-TWO";
    f.source.variations.push(entry);
  }
  Object.assign(f.source.products[0], { upsell_ids: [20], cross_sell_ids: [] });
  Object.assign(f.source.products[1], { upsell_ids: [], cross_sell_ids: [10] });
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].upsellSourceIds, [20]);
  assert.deepEqual(plan.request.products[1].crossSellSourceIds, [10]);
  for (const links of [[10], [99], [20, 20], ["20"], null]) {
    const source = structuredClone(f.source);
    source.products[0].upsell_ids = links;
    assert.equal(planWooVariableCatalog(source, f.mappings, f.options).request, null);
  }
  delete f.source.products[1].upsell_ids;
  assert.equal(planWooVariableCatalog(f.source, f.mappings, f.options).request, null);
});

void test("maps reviewed simple targets without interpreting source IDs as target IDs", async () => {
  const f = await fixture();
  f.source.linkedProducts = [
    { id: 30, type: "simple", status: "publish", sku: "SIMPLE", targetProductId: "simple-target" },
  ];
  f.source.products[0].upsell_ids = [30];
  const plan = planWooVariableCatalog(f.source, f.mappings, f.options);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.linkedProducts, [
    { sourceId: 30, productId: "simple-target", sku: "SIMPLE" },
  ]);
  f.source.linkedProducts[0].type = "external";
  assert.throws(() => planWooVariableCatalog(f.source, f.mappings, f.options));
});

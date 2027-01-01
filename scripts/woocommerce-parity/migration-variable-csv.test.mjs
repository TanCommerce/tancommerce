import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { tokenizeProductCsv } from "../../packages/core/src/product-csv-import.ts";
import { planWooVariableCsv } from "./migration-variable-csv.mjs";

const encode = (cells) =>
  cells
    .map((value) =>
      /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : value,
    )
    .join(",");

async function fixture() {
  const base = JSON.parse(
    await readFile(new URL("./fixtures/variable-catalog.json", import.meta.url), "utf8"),
  );
  const headers = [
    "ID",
    "Type",
    "SKU",
    "Name",
    "Published",
    "Parent",
    "MPN",
    "Visibility in catalog",
    "Description",
    "Tax status",
    "Tax class",
    "Regular price",
    "Sale price",
    "Stock",
    "In stock?",
    "Backorders allowed?",
    "Low stock amount",
    "Sold individually?",
    "Allow customer reviews?",
    "Position",
    "Attribute 1 name",
    "Attribute 1 value(s)",
    "Attribute 1 visible",
    "Attribute 1 global",
    "Attribute 1 default",
    "Attribute 2 name",
    "Attribute 2 value(s)",
    "Attribute 2 visible",
    "Attribute 2 global",
  ];
  const rows = [
    [
      10,
      "variable",
      "SHIRT",
      "Shirt",
      1,
      "",
      "",
      "visible",
      "Cotton",
      "taxable",
      "",
      "",
      "",
      "",
      1,
      0,
      "",
      0,
      1,
      0,
      "Color",
      "Red, Blue",
      1,
      1,
      "Red",
      "Size",
      "Large",
      1,
      1,
    ],
    [
      11,
      "variation",
      "SHIRT-RED",
      "",
      1,
      "SHIRT",
      "0000123400",
      "",
      "",
      "taxable",
      "parent",
      "12.00",
      "10.00",
      3,
      1,
      0,
      "",
      0,
      0,
      0,
      "Color",
      "Red",
      "",
      1,
      "",
      "Size",
      "Large",
      "",
      1,
    ],
    [
      12,
      "variation, virtual",
      "SHIRT-ANY",
      "",
      1,
      "id:10",
      "",
      "",
      "",
      "taxable",
      "parent",
      "13.00",
      "",
      "",
      1,
      0,
      "",
      0,
      0,
      1,
      "Color",
      "",
      "",
      1,
      "",
      "Size",
      "Large",
      "",
      1,
    ],
  ];
  base.mappings[0].attributes.forEach((attribute) =>
    Object.assign(attribute, { variation: true, sourceGlobal: true }),
  );
  return {
    csv: [headers, ...rows].map(encode).join("\n"),
    mappings: base.mappings,
    options: { ...base.options, woocommerceVersion: "11.4.1", currencyDecimals: 2 },
    sourceProducts: [{ id: 10, slug: "shirt", variationIds: [11, 12] }],
  };
}

void test("plans the reviewed 11.4.2 variable CSV subset and preserves its source version", async () => {
  const f = await fixture();
  f.options.woocommerceVersion = "11.4.2";
  const plan = planWooVariableCsv(f);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.ok(plan.request);
});

void test("maps Woo CSV parent SKU, ID links, MPN and wildcard variations", async () => {
  const input = await fixture();
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  const product = plan.request.products[0];
  assert.equal(product.sku, "SHIRT");
  assert.deepEqual(product.defaultTermIds, ["red"]);
  assert.equal(product.variants[0].mpn, "0000123400");
  assert.deepEqual(product.variants[1].anyAttributeIds, ["color"]);
  assert.equal(product.variants[1].virtual, true);
  assert.equal(plan.request.apply, false);
  assert.equal(plan.canCutOver, false);
});

function withSaleDates(input, start, end, parentStart = "") {
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, index) =>
      encode([
        ...cells,
        ...(index === 0
          ? ["Date sale price starts", "Date sale price ends"]
          : index === 1
            ? [parentStart, ""]
            : index === 2
              ? [start, end]
              : ["", ""]),
      ]),
    )
    .join("\n");
  return input;
}

void test("maps whole-day variation sales across DST using the source store time zone", async () => {
  const input = withSaleDates(await fixture(), "2026-03-08", "2026-03-08 23:59:59");
  input.options.timeZone = "America/New_York";
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.saleTimeZone, "America/New_York");
  assert.equal(plan.request.products[0].variants[0].saleStartsOn, "2026-03-08");
  assert.equal(plan.request.products[0].variants[0].saleEndsOn, "2026-03-08");
});

void test("rejects ambiguous or unsupported sale schedules", async () => {
  for (const [start, end, timeZone, parentStart] of [
    ["2026-03-08", "", undefined, ""],
    ["2026-03-08", "", "Invalid/Zone", ""],
    ["2026-03-08 01:00:00", "", "America/New_York", ""],
    ["", "2026-03-08 12:00:00", "America/New_York", ""],
    ["2026-02-30", "", "UTC", ""],
    ["2026-03-08", "2026-03-07", "UTC", ""],
    ["", "", "UTC", "2026-03-08"],
  ]) {
    const input = withSaleDates(await fixture(), start, end, parentStart);
    input.options.timeZone = timeZone;
    try {
      const plan = planWooVariableCsv(input);
      assert.equal(plan.request, null);
      assert.ok(plan.diagnostics.some(({ reason }) => reason === "scheduled_sale"));
    } catch (error) {
      assert.match(error.message, /scheduled_sale/);
    }
  }
});

void test("blocks incomplete inventory, ambiguous links, unsupported fields and changed mappings", async () => {
  for (const [index, change] of [
    (f) => f.sourceProducts[0].variationIds.pop(),
    (f) => (f.csv = f.csv.replace("id:10", "missing")),
    (f) => (f.csv = f.csv.replace("SHIRT-RED,", "SHIRT-ANY,")),
    (f) => (f.mappings[0].attributes[0].sourceGlobal = false),
    (f) =>
      (f.csv = f.csv
        .replace("Cotton,taxable", "Cotton,taxable")
        .replace("12.00,10.00", "12.00,99.00")),
  ].entries()) {
    const input = await fixture();
    change(input);
    let plan;
    try {
      plan = planWooVariableCsv(input);
    } catch {
      continue;
    }
    assert.equal(plan.request, null, `mutation ${index}`);
  }
});

void test("rejects malformed and unsupported CSV rather than exporting partial requests", async () => {
  const input = await fixture();
  for (const csv of [
    input.csv + '\n"unterminated',
    input.csv.replace("MPN,", "MPN,MPN,"),
    input.csv.replace("Description,", "Description,Images,"),
  ]) {
    assert.throws(() => planWooVariableCsv({ ...input, csv }));
  }
});

void test("accepts empty standard Woo export columns and rejects populated unmapped fields", async () => {
  const input = await fixture();
  const [header, ...rows] = input.csv.split("\n");
  const csv = [
    header + ",Categories,Tags,Cost of goods",
    ...rows.map((row) => row + ",,,0.00"),
  ].join("\n");
  assert.ok(planWooVariableCsv({ ...input, csv }).request);
  assert.throws(() =>
    planWooVariableCsv({ ...input, csv: csv.replace(",,,0.00", ",Clothing,,0.00") }),
  );
  assert.throws(() => planWooVariableCsv({ ...input, csv: csv.replace(",,,0.00", ",,,12.50") }));
});

void test("decodes Woo description line breaks without losing literal escapes", async () => {
  const input = await fixture();
  input.csv = input.csv.replace("Cotton", String.raw`Cotton\nSecond \\n literal`);
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].description, "Cotton\nSecond \\n literal");
});

void test("maps explicit low-stock CSV values including zero", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  const index = records[0].cells.indexOf("Low stock amount");
  assert.ok(index >= 0);
  const lines = records.map(({ cells }, row) => {
    if (row > 0) {
      cells[index] = row === 1 ? "4" : row === 2 ? "0" : "";
    }
    return encode(cells);
  });
  const plan = planWooVariableCsv({ ...input, csv: lines.join("\n") });
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].lowStockAmount, 4);
  assert.equal(plan.request.products[0].variants[0].lowStockAmount, 0);
});

void test("maps blank variation stock to shared parent stock when enabled", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  const stock = records[0].cells.indexOf("Stock");
  const status = records[0].cells.indexOf("In stock?");
  const backorders = records[0].cells.indexOf("Backorders allowed?");
  records[1].cells[stock] = "7";
  records[1].cells[status] = "1";
  records[1].cells[backorders] = "0";
  records[2].cells[stock] = "";
  records[2].cells[status] = "1";
  records[2].cells[backorders] = "0";
  const plan = planWooVariableCsv({
    ...input,
    csv: records.map(({ cells }) => encode(cells)).join("\n"),
  });
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].variants[0].stockSource, "product");
  assert.equal(plan.request.products[0].sharedStock.quantity, 7);
});

void test("maps variation GTIN columns and rejects parent or invalid identifiers", async () => {
  const input = await fixture();
  const original = input.csv;
  function withGtins(parent, child) {
    return tokenizeProductCsv(original)
      .records.map(({ cells }, index) =>
        encode([
          ...cells,
          index === 0 ? "GTIN, UPC, EAN, or ISBN" : index === 1 ? parent : index === 2 ? child : "",
        ]),
      )
      .join("\n");
  }
  input.csv = withGtins("", "00012345678905");
  assert.equal(planWooVariableCsv(input).request.products[0].variants[0].gtin, "00012345678905");
  input.csv = withGtins("12345678", "");
  assert.throws(() => planWooVariableCsv(input), /unsupported_parent_gtin/);
  input.csv = withGtins("", "ABC123");
  assert.equal(planWooVariableCsv(input).request, null);
});

void test("maps parent merchandising fields and rejects variation-level values", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  records[0].cells.push("Is featured?", "Short description");
  records[1].cells.push("1", String.raw`Brief\nSecond`);
  for (const row of records.slice(2)) {
    row.cells.push("0", "");
  }
  const csv = records.map(({ cells }) => encode(cells)).join("\n");
  const plan = planWooVariableCsv({ ...input, csv });
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].featured, true);
  assert.equal(plan.request.products[0].shortDescription, "Brief\nSecond");
  records[2].cells[records[2].cells.length - 2] = "1";
  assert.throws(() =>
    planWooVariableCsv({ ...input, csv: records.map(({ cells }) => encode(cells)).join("\n") }),
  );
});

void test("maps parent and variation purchase notes", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  records[0].cells.push("Purchase note");
  records[1].cells.push("Instructions");
  for (const row of records.slice(2)) {
    row.cells.push("");
  }
  const csv = records.map(({ cells }) => encode(cells)).join("\n");
  assert.equal(
    planWooVariableCsv({ ...input, csv }).request.products[0].purchaseNote,
    "Instructions",
  );
  records[2].cells[records[2].cells.length - 1] = "Variation instructions";
  const withVariation = planWooVariableCsv({
    ...input,
    csv: records.map(({ cells }) => encode(cells)).join("\n"),
  });
  assert.equal(
    withVariation.request.products[0].variants[0].purchaseNote,
    "Variation instructions",
  );
});

void test("maps parent and variation customs columns and rejects invalid values", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  records[0].cells.push("Commodity code (HS code)", "Country of origin", "Customs description");
  records[1].cells.push("0012.34", "ng", "Cotton shirt");
  records[2].cells.push("00123456", "gb", "Red shirt");
  records[3].cells.push("", "", "");
  const csv = records.map(({ cells }) => encode(cells)).join("\n");
  const plan = planWooVariableCsv({ ...input, csv });
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.request.products[0].customsCommodityCode, "001234");
  assert.equal(plan.request.products[0].variants[0].customsCountryOfOrigin, "GB");
  records[2].cells[records[2].cells.length - 1] = "<invalid>";
  assert.throws(() =>
    planWooVariableCsv({ ...input, csv: records.map(({ cells }) => encode(cells)).join("\n") }),
  );
});

void test("maps opted-in product and variation quantity metadata without accepting invalid values", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, index) =>
      encode([
        ...cells,
        ...(index === 0
          ? [
              "Meta: minimum_allowed_quantity",
              "Meta: maximum_allowed_quantity",
              "Meta: minmax_cart_exclude",
            ]
          : index === 1
            ? ["2", "8", "no"]
            : index === 2
              ? ["3", "6", "yes"]
              : ["", "", "no"]),
      ]),
    )
    .join("\n");
  assert.throws(() => planWooVariableCsv(input), /unsupported_header/);
  input.options.includeQuantityRules = true;
  const product = planWooVariableCsv(input).request.products[0];
  assert.equal(product.csvMeta["Meta: minimum_allowed_quantity"], "2");
  assert.equal(product.variants[0].csvMeta["Meta: minimum_allowed_quantity"], "3");
  assert.equal(product.variants[0].csvMeta["Meta: minmax_cart_exclude"], "yes");
  assert.throws(
    () => planWooVariableCsv({ ...input, csv: input.csv.replace(",3,6,yes", ",bad,6,yes") }),
    /invalid_quantity_rule/,
  );
});

void test("maps only exact reviewed CSV image URLs for parents and single-image variations", async () => {
  const input = await fixture();
  input.imageMappings = [
    {
      sourceId: 1,
      sourceUrl: "https://shop.example/front.jpg",
      targetPath: "/api/media/front.jpg",
    },
    { sourceId: 2, sourceUrl: "https://shop.example/back.jpg", targetPath: "/api/media/back.jpg" },
  ];
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, i) =>
      encode([
        ...cells,
        i === 0
          ? "Images"
          : i === 1
            ? "https://shop.example/front.jpg, https://shop.example/back.jpg"
            : i === 2
              ? "https://shop.example/back.jpg"
              : "",
      ]),
    )
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].images, [
    "/api/media/front.jpg",
    "/api/media/back.jpg",
  ]);
  assert.deepEqual(plan.request.products[0].variants[0].images, ["/api/media/back.jpg"]);
  input.csv = input.csv.replace(
    "https://shop.example/back.jpg",
    "https://unknown.example/back.jpg",
  );
  assert.throws(() => planWooVariableCsv(input), /unmapped_image/);
});

void test("maps CSV taxonomy only through reviewed source paths and names", async () => {
  const input = await fixture();
  input.categoryMappings = [
    {
      sourceId: 1,
      sourceName: "Shirts",
      sourceSlug: "shirts",
      sourcePath: ["Clothing", "Shirts"],
      targetId: "shirts",
      path: ["Clothing", "Shirts"],
    },
  ];
  input.tagMappings = [
    {
      sourceId: 2,
      sourceName: "Summer",
      sourceSlug: "summer",
      targetId: "summer",
      targetName: "Summer",
    },
  ];
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, i) =>
      encode([
        ...cells,
        ...(i === 0
          ? ["Categories", "Tags"]
          : i === 1
            ? ["Clothing > Shirts", "Summer"]
            : ["", ""]),
      ]),
    )
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].categories, [
    { id: "shirts", path: ["Clothing", "Shirts"] },
  ]);
  assert.deepEqual(plan.request.products[0].tags, [{ id: "summer", path: ["Summer"] }]);
  input.categoryMappings[0].sourcePath = ["Other", "Shirts"];
  assert.throws(() => planWooVariableCsv(input), /unmapped_taxonomy/);
});

void test("maps unit-bearing variable CSV measurements and rejects mixed units", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, i) =>
      encode([
        ...cells,
        ...(i === 0
          ? ["Weight (lbs)", "Length (in)", "Width (in)", "Height (in)"]
          : ["2", "3", "", "1"]),
      ]),
    )
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.measurementUnits, { weight: "lbs", dimension: "in" });
  assert.deepEqual(plan.request.products[0].variants[0].measurements, {
    weight: "2",
    length: "3",
    width: "",
    height: "1",
  });
  input.csv = input.csv.replace("Width (in)", "Width (cm)");
  assert.throws(() => planWooVariableCsv(input), /measurement_units/);
});

void test("maps exact shipping class slugs in variable CSV", async () => {
  const input = await fixture();
  input.shippingClassMappings = [
    { sourceId: 4, sourceSlug: "bulky", targetId: "bulky", targetName: "Bulky" },
  ];
  const { records } = tokenizeProductCsv(input.csv);
  input.csv = records
    .map(({ cells }, i) => encode([...cells, i === 0 ? "Shipping class" : i === 1 ? "bulky" : ""]))
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.request.products[0].shippingClass, { id: "bulky", name: "Bulky" });
  assert.equal(plan.request.products[0].variants[0].shippingClass, null);
  input.csv = input.csv.replace("bulky", "unknown");
  assert.throws(() => planWooVariableCsv(input), /unmapped_shipping_class/);
});

void test("resolves recommendation columns by exact SKU or source ID and rejects variation links", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  const addLinks = (parent, variation = "") =>
    records
      .map(({ cells }, index) =>
        encode([
          ...cells,
          ...(index === 0 ? ["Upsells", "Cross-sells"] : [index === 1 ? parent : variation, ""]),
        ]),
      )
      .join("\n");
  for (const reference of ["SHIRT-RED", "id:999"]) {
    assert.throws(() => planWooVariableCsv({ ...input, csv: addLinks(reference) }));
  }
  assert.equal(planWooVariableCsv({ ...input, csv: addLinks("SHIRT, id:10") }).request, null);
  assert.throws(() => planWooVariableCsv({ ...input, csv: addLinks("", "SHIRT") }));
  const plan = planWooVariableCsv({ ...input, csv: addLinks("") });
  assert.deepEqual(plan.request.products[0].upsellSourceIds, []);
  assert.deepEqual(plan.request.products[0].crossSellSourceIds, []);
});

void test("maps forward and reverse CSV links without treating variation SKUs as products", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  const [header, ...rows] = records.map(({ cells }) => cells);
  const second = rows.map((row, index) => {
    const copy = [...row];
    copy[0] = String(Number(row[0]) + 10);
    copy[2] += "-TWO";
    if (index === 0) {
      copy[3] = "Second shirt";
    } else {
      copy[5] = "id:20";
    }
    return copy;
  });
  input.sourceProducts.push({ id: 20, slug: "second-shirt", variationIds: [21, 22] });
  input.mappings.push({ ...structuredClone(input.mappings[0]), sourceProductId: 20 });
  input.csv = [
    [...header, "Upsells", "Cross-sells"],
    ...rows.map((row, index) => [...row, index === 0 ? "SHIRT-TWO" : "", ""]),
    ...second.map((row, index) => [...row, "", index === 0 ? "id:10" : ""]),
  ]
    .map(encode)
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.request.products[0].upsellSourceIds, [20]);
  assert.deepEqual(plan.request.products[1].crossSellSourceIds, [10]);
});

void test("resolves reviewed simple targets from CSV and rejects ambiguous SKUs", async () => {
  const input = await fixture();
  const { records } = tokenizeProductCsv(input.csv);
  input.linkedProducts = [
    { id: 30, type: "simple", status: "publish", sku: "SIMPLE", targetProductId: "simple-target" },
  ];
  input.csv = records
    .map(({ cells }, index) =>
      encode([
        ...cells,
        ...(index === 0
          ? ["Upsells", "Cross-sells"]
          : index === 1
            ? ["SIMPLE", "id:30"]
            : ["", ""]),
      ]),
    )
    .join("\n");
  const plan = planWooVariableCsv(input);
  assert.deepEqual(plan.request.products[0].upsellSourceIds, [30]);
  assert.deepEqual(plan.request.products[0].crossSellSourceIds, [30]);
  input.linkedProducts[0].sku = "SHIRT-RED";
  assert.throws(() => planWooVariableCsv(input));
});

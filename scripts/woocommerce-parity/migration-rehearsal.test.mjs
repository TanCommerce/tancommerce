import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  variableCatalogImportedId,
  variableCatalogProductDocument,
  variableCatalogVariantDocument,
} from "../../packages/core/src/variable-catalog-import-ops.ts";
import { planWooVariableCatalog } from "./migration-variable-catalog.mjs";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import { planWooTaxCsv } from "./migration-tax-csv.mjs";
import { planWooDownloadEntitlements } from "./migration-download-entitlements.mjs";
import { rehearseWooMigration } from "./migration-rehearsal.mjs";

function fixture() {
  const source = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    products: [
      {
        id: 1,
        type: "simple",
        sku: "MUG",
        name: "Mug",
        slug: "mug",
        status: "publish",
        regular_price: "12.00",
        sale_price: "",
        mpn: "",
        catalog_visibility: "visible",
        description: "Ceramic",
        tax_status: "taxable",
        tax_class: "",
        manage_stock: true,
        stock_quantity: 3,
        stock_status: "instock",
        backorders: "no",
        low_stock_amount: null,
        virtual: false,
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 0,
      },
    ],
    variations: [],
    customers: [{ id: 2, email: "private@example.test" }],
    orders: [
      {
        id: 3,
        status: "processing",
        customer_id: 2,
        currency: "USD",
        total: "12.00",
        discount_total: "0",
        shipping_total: "0",
        total_tax: "0",
        refunds: [],
        fee_lines: [],
        shipping_lines: [],
        coupon_lines: [],
        line_items: [
          {
            product_id: 1,
            variation_id: 0,
            quantity: 1,
            subtotal: "12.00",
            total: "12.00",
            subtotal_tax: "0",
            total_tax: "0",
          },
        ],
      },
    ],
    refunds: [],
    downloadPermissions: [],
    taxRates: [
      {
        id: 4,
        country: "US",
        state: "CA",
        postcodes: [],
        cities: [],
        rate: "8.2500",
        name: "California",
        priority: 1,
        compound: false,
        shipping: true,
        order: 0,
        class: "standard",
      },
    ],
  };
  const productOptions = { currency: "USD", priceBasis: "exclusive" };
  const observedAt = "2026-12-28T12:00:00.000Z";
  return {
    mappingVersion: "mapping-v1",
    sourceSnapshotRef: "snapshot-1",
    source,
    productOptions,
    knownTaxClasses: [],
    mappings: {
      variants: [{ productId: 1, variationId: 0, targetVariantId: "v1" }],
      customers: [{ sourceId: 2, targetId: "c1" }],
      orders: [
        {
          sourceOrderId: 3,
          sourceStatus: "processing",
          targetOrderId: "o1",
          expectedStatus: "processing",
        },
      ],
      refunds: [],
    },
    targets: {
      products: [
        {
          csv: planWooProductCsv(source, productOptions).csv,
          count: 1,
          unsupported: [],
          omissions: [],
        },
      ],
      catalogBindings: [
        { productId: 1, targetVariantId: "v1", sku: "MUG", observedAt, evidenceRef: "catalog-1" },
      ],
      taxRates: { csv: planWooTaxCsv(source).csv, count: 1 },
      customers: [
        {
          targetId: "c1",
          email: "private@example.test",
          emailVerified: true,
          observedAt,
          evidenceRef: "identity-1",
        },
      ],
      orders: [
        {
          orderId: "o1",
          status: "processing",
          paymentStatus: "paid",
          currency: "USD",
          amount: 1200,
          refundedAmount: 0,
          items: [{ variantId: "v1", quantity: 1, unitAmount: 1200, refundedQuantity: 0 }],
        },
      ],
      orderBindings: [
        {
          sourceOrderId: 3,
          targetOrderId: "o1",
          targetCustomerId: "c1",
          observedAt,
          evidenceRef: "ownership-1",
        },
      ],
      payments: [
        {
          sourceOrderId: 3,
          status: "paid",
          kind: "provider",
          reference: "payment-1",
          observedAt,
          currency: "USD",
          capturedAmount: 1200,
        },
      ],
    },
  };
}

void test("combines source and target checks without exposing private data or authorizing cutover", () => {
  const report = rehearseWooMigration(fixture());
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  assert.equal(report.canCutOver, false);
  assert.doesNotMatch(JSON.stringify(report), /private@example|payment-1|catalog-1/);
  assert.ok(report.externalGates.includes("separate_cutover_approval"));
});

void test("rehearses bounded WooCommerce 11.4.2 input and rejects unreviewed versions", () => {
  const input = fixture();
  input.source.woocommerceVersion = "11.4.2";
  const report = rehearseWooMigration(input);
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  assert.equal(report.canCutOver, false);
  input.source.woocommerceVersion = "11.5.0";
  assert.throws(() => rehearseWooMigration(input), /Invalid rehearsal manifest/);
});

void test("composes download entitlement reconciliation with order ownership and target grants", () => {
  const input = fixture();
  input.source.woocommerceVersion = "11.4.2";
  const permission = {
    permissionId: 9,
    sourceOrderId: 3,
    sourceCustomerId: 2,
    active: true,
    ownerVerified: true,
    filePresent: true,
    productId: 1,
    downloadId: "source-download-1",
    fileName: "Guide.pdf",
    downloadsRemaining: "2",
    downloadCount: 1,
    accessExpiresAt: "2027-04-01T00:00:00.000Z",
  };
  input.source.downloadPermissions = [permission];
  const orderId = `checkout-${"c".repeat(64)}`;
  input.mappings.orders[0].targetOrderId = orderId;
  input.targets.orders[0].orderId = orderId;
  input.targets.orderBindings[0].targetOrderId = orderId;
  const downloadEntitlements = {
    orders: [
      {
        sourceOrderId: 3,
        sourceCustomerId: 2,
        targetOrderId: orderId,
        ownerVerified: true,
        ownerEvidenceRef: "ownership-1",
        status: "processing",
        paymentStatus: "paid",
        amount: 1200,
        refundedAmount: 0,
      },
    ],
    assets: [
      {
        sourceProductId: 1,
        downloadId: "source-download-1",
        targetProductId: "product-1",
        targetVariantId: "v1",
        assetId: "private-asset-1",
        quantity: 1,
      },
    ],
  };
  const plan = planWooDownloadEntitlements({
    woocommerceVersion: input.source.woocommerceVersion,
    permissions: input.source.downloadPermissions,
    ...downloadEntitlements,
  });
  input.targets.orders[0].downloadSnapshot = plan.orderSnapshots[0].downloadSnapshot;
  input.targets.downloadGrants = plan.grants.map(({ id, data }) => ({ id, doc: data }));
  input.downloadEntitlements = downloadEntitlements;

  const report = rehearseWooMigration(input);
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  assert.deepEqual(report.checks.downloadEntitlements, {
    status: "passed",
    counts: { sourceOrders: 1, sourceGrants: 1, observedGrants: 1, orderSnapshots: 1 },
  });
  assert.equal(report.canCutOver, false);

  input.targets.downloadGrants[0].doc.downloadCount = 0;
  assert.equal(rehearseWooMigration(input).checks.downloadEntitlements.status, "blocked");
  delete input.downloadEntitlements;
  assert.equal(rehearseWooMigration(input).checks.downloadEntitlements.status, "blocked");
});

void test("blocks mismatched catalog identities, payment evidence and unsupported variations", () => {
  const data = fixture();
  data.targets.catalogBindings[0].targetVariantId = "wrong";
  data.targets.payments[0].capturedAmount = 1199;
  data.targets.orderBindings[0].targetCustomerId = "another-customer";
  data.source.variations.push({ parentId: 1, data: { id: 8 } });
  const report = rehearseWooMigration(data);
  assert.equal(report.localChecksPassed, false);
  assert.equal(report.checks.catalogBindings.status, "blocked");
  assert.equal(report.checks.payments.status, "blocked");
  assert.equal(report.checks.orderOwnership.status, "blocked");
  assert.equal(report.checks.variations.status, "blocked");
});

void test("rejects missing sections and blocks incomplete target evidence", () => {
  const data = fixture();
  delete data.source.taxRates;
  assert.throws(() => rehearseWooMigration(data));
  const missing = fixture();
  missing.targets.customers = [];
  missing.targets.products = [];
  missing.targets.taxRates.count = 2;
  assert.equal(rehearseWooMigration(missing).localChecksPassed, false);
});

void test("does not pass an empty snapshot or unsupported refunded orders", () => {
  const data = fixture();
  for (const key of ["products", "variations", "customers", "orders", "refunds", "taxRates"]) {
    data.source[key] = [];
  }
  for (const key of ["variants", "customers", "orders", "refunds"]) {
    data.mappings[key] = [];
  }
  for (const key of [
    "products",
    "catalogBindings",
    "customers",
    "orders",
    "orderBindings",
    "payments",
  ]) {
    data.targets[key] = [];
  }
  data.targets.taxRates = null;
  assert.equal(rehearseWooMigration(data).localChecksPassed, false);
  const refunded = fixture();
  refunded.source.orders[0].refunds = [{ id: 5 }];
  refunded.source.refunds = [{ orderId: 3, data: { id: 5, amount: "1.00" } }];
  refunded.mappings.refunds = [
    {
      sourceOrderId: 3,
      targetOrderId: "o1",
      refunds: [{ sourceRefundId: 5, targetRequestId: "r1" }],
    },
  ];
  refunded.targets.orders[0].refundedAmount = 100;
  refunded.targets.orders[0].refundHistory = [{ requestId: "r1", amount: 100 }];
  const report = rehearseWooMigration(refunded);
  assert.equal(report.localChecksPassed, false);
  assert.equal(report.checks.orders.reason, "unmapped_orders");
  assert.equal(report.checks.refunds.status, "passed");
  refunded.targets.orders[0].refundHistory[0].amount = 99;
  assert.equal(rehearseWooMigration(refunded).checks.refunds.status, "blocked");
});

void test("rejects refund evidence bound to a different target order", () => {
  const data = fixture();
  data.source.orders[0].refunds = [{ id: 5 }];
  data.source.refunds = [{ orderId: 3, data: { id: 5, amount: "1.00" } }];
  data.mappings.refunds = [
    {
      sourceOrderId: 3,
      targetOrderId: "other-order",
      refunds: [{ sourceRefundId: 5, targetRequestId: "r1" }],
    },
  ];
  data.targets.orders.push({
    orderId: "other-order",
    currency: "USD",
    refundedAmount: 100,
    refundHistory: [{ requestId: "r1", amount: 100 }],
  });
  assert.equal(rehearseWooMigration(data).checks.refunds.status, "blocked");
  assert.equal(rehearseWooMigration(data).checks.refunds.reason, "refund_order_binding_mismatch");
  data.mappings.refunds[0].targetOrderId = "o1";
  data.mappings.orders.push({ ...data.mappings.orders[0] });
  assert.equal(rehearseWooMigration(data).checks.refunds.reason, "invalid_order_binding");
});

void test("CLI distinguishes passing, blocked and invalid manifests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "woo-rehearsal-"));
  try {
    const path = join(dir, "manifest.json");
    const cli = fileURLToPath(new URL("./migration-rehearsal.mjs", import.meta.url));
    const data = fixture();
    await writeFile(path, JSON.stringify(data));
    assert.equal(spawnSync(process.execPath, [cli, path]).status, 0);
    data.targets.payments = [];
    await writeFile(path, JSON.stringify(data));
    assert.equal(spawnSync(process.execPath, [cli, path]).status, 1);
    await writeFile(path, "{");
    const invalid = spawnSync(process.execPath, [cli, path]);
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stderr.toString(), /manifest.json/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test("reconciles mixed simple and variable catalogs against the same order mappings", async () => {
  const input = fixture();
  const variable = JSON.parse(
    await readFile(new URL("./fixtures/variable-catalog.json", import.meta.url), "utf8"),
  );
  variable.source.products[0].sku = "SHIRT-PARENT";
  input.source.products.push(...variable.source.products);
  input.source.variations.push(...variable.source.variations);
  const planned = planWooVariableCatalog(variable.source, variable.mappings, variable.options)
    .request.products[0];
  const productId = variableCatalogImportedId(
    variable.options.sourceKey,
    "product",
    planned.sourceId,
  );
  const observedAt = "2026-12-28T12:00:00.000Z";
  const variants = planned.variants.map((variant) => ({
    sourceId: variant.sourceId,
    variantId: variableCatalogImportedId(variable.options.sourceKey, "variant", variant.sourceId),
    document: variableCatalogVariantDocument(variant, productId),
  }));
  input.variableCatalog = {
    mappings: variable.mappings,
    options: variable.options,
    targets: {
      observedAt,
      evidenceRef: "variable-observation",
      attributes: variable.mappings[0].attributes.map((binding) => ({
        id: binding.targetAttributeId,
        name: binding.sourceName,
        published: true,
      })),
      terms: variable.mappings[0].attributes.flatMap((binding) =>
        binding.terms.map((term) => ({
          id: term.targetTermId,
          name: term.option,
          attribute: binding.targetAttributeId,
          published: true,
        })),
      ),
      products: [
        {
          sourceId: planned.sourceId,
          productId,
          document: variableCatalogProductDocument(planned),
          variants,
        },
      ],
    },
  };
  for (const variant of variants) {
    input.mappings.variants.push({
      productId: 10,
      variationId: variant.sourceId,
      targetVariantId: variant.variantId,
    });
    input.targets.catalogBindings.push({
      productId: 10,
      variationId: variant.sourceId,
      targetVariantId: variant.variantId,
      sku: variant.document.sku,
      observedAt,
      evidenceRef: "variant-observation",
    });
  }
  const report = rehearseWooMigration(input);
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  assert.equal(report.canCutOver, false);
  variants[0].document.priceCents++;
  assert.equal(rehearseWooMigration(input).checks.variations.status, "blocked");
  assert.equal(rehearseWooMigration(input).checks.catalogBindings.status, "blocked");
  variants[0].document.priceCents--;
  Object.assign(input.source.products[0], { upsell_ids: [10], cross_sell_ids: [] });
  Object.assign(input.source.products[1], { upsell_ids: [], cross_sell_ids: [1] });
  input.targets.catalogBindings[0].targetProductId = "simple-target";
  input.targets.products[0].bindings = [
    { productId: "simple-target", variantId: "v1", sku: "MUG" },
  ];
  const simplePlan = planWooProductCsv(
    {
      ...input.source,
      products: [input.source.products[0]],
      linkedProducts: [
        { id: 10, type: "variable", status: "publish", sku: input.source.products[1].sku },
      ],
    },
    input.productOptions,
  );
  input.targets.products[0].csv = simplePlan.csv;
  input.variableCatalog.targets.products[0].document.crossSells = ["simple-target"];
  input.variableCatalog.targets.linkedProducts = [
    {
      sourceId: 1,
      productId: "simple-target",
      document: { productType: "simple", published: true },
      variants: [{ document: { product: "simple-target", sku: "MUG", published: true } }],
    },
  ];
  const linked = rehearseWooMigration(input);
  assert.equal(linked.localChecksPassed, true, JSON.stringify(linked.checks));
  input.targets.products[0].bindings[0].productId = "wrong";
  assert.equal(rehearseWooMigration(input).checks.variations.status, "blocked");
  input.targets.products[0].bindings[0].productId = "simple-target";
  input.variableCatalog.targets.products[0].document.crossSells = ["wrong"];
  assert.equal(rehearseWooMigration(input).checks.variations.status, "blocked");
});

void test("requires financial evidence for adjusted orders and still checks payment and ownership", () => {
  const input = fixture();
  const order = input.source.orders[0];
  Object.assign(order, {
    prices_include_tax: false,
    total: "16.50",
    discount_total: "2.00",
    discount_tax: "0.20",
    shipping_total: "5.00",
    shipping_tax: "0.50",
    total_tax: "1.50",
    shipping_lines: [{ total: "5.00", total_tax: "0.50" }],
    coupon_lines: [{ discount: "2.00", discount_tax: "0.20" }],
  });
  Object.assign(order.line_items[0], { total: "10.00", subtotal_tax: "1.20", total_tax: "1.00" });
  input.targets.orders[0].amount = 1650;
  input.targets.payments[0].capturedAmount = 1650;
  assert.equal(rehearseWooMigration(input).checks.orders.status, "blocked");
  input.orderFinancialEvidence = [
    {
      orderId: "o1",
      currency: "USD",
      amount: 1650,
      status: "processing",
      items: [{ variantId: "v1", quantity: 1, unitAmount: 1200 }],
      pricing: {
        currency: "USD",
        subtotal: 1200,
        payableAmount: 1650,
        adjustments: {
          shipping: 500,
          discount: 200,
          tax: 150,
          taxBreakdown: {
            priceBasis: "exclusive",
            taxAmount: 150,
            lines: [{ variantId: "v1", taxAmount: 100 }],
            shipping: { taxAmount: 50 },
          },
        },
        coupon: { discount: 200, lineDiscounts: [{ variantId: "v1", amount: 200 }] },
      },
    },
  ];
  const report = rehearseWooMigration(input);
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  assert.equal(report.canCutOver, false);
  input.targets.payments[0].capturedAmount = 1649;
  assert.equal(rehearseWooMigration(input).checks.payments.status, "blocked");
  input.orderFinancialEvidence[0].pricing.coupon.lineDiscounts[0].amount = 199;
  assert.equal(rehearseWooMigration(input).checks.orderFinancials.status, "blocked");
  assert.equal(rehearseWooMigration(input).checks.orders.status, "blocked");
});

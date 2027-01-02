import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import { planHistoricalRefundGroups } from "./migration-historical-refund-groups.mjs";
import { planHistoricalRefundedOrders } from "./migration-historical-refunded-orders.mjs";
import { reconcileHistoricalRefunds } from "./reconcile-historical-refunds.mjs";
import { rehearseWooMigration } from "./migration-rehearsal.mjs";

function fixture(full = false) {
  const manifest = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const source = manifest.source;
  Object.assign(source, {
    products: [
      {
        id: 2,
        type: "simple",
        sku: "SAND",
        name: "Sand",
        slug: "sand",
        status: "publish",
        regular_price: "12.00",
        sale_price: "",
        mpn: "",
        catalog_visibility: "visible",
        description: "",
        tax_status: "taxable",
        tax_class: "",
        manage_stock: false,
        stock_quantity: null,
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
    customers: [],
    taxRates: [],
    refunds: [
      {
        orderId: 10,
        data: {
          id: 11,
          amount: full ? "24.00" : "6.00",
          date_created_gmt: "2026-12-02T12:00:00",
          line_items: [],
          reason: "",
          meta_data: [],
        },
      },
    ],
  });
  source.orders[0].status = full ? "refunded" : "processing";
  source.orders[0].refunds = [{ id: 11, total: full ? "-24.00" : "-6.00" }];
  manifest.refundObservations = [
    {
      sourceOrderId: 10,
      sourceRefundId: 11,
      provider: "stripe",
      reference: "re_test_1",
      evidenceRef: "refund-verified-1",
      refundedAt: "2026-12-02T12:00:00.000Z",
      observedAt: "2026-12-03T12:00:00.000Z",
      amount: full ? 2400 : 600,
      currency: "USD",
      status: "succeeded",
    },
  ];
  const order = planHistoricalRefundedOrders(manifest).request.orders[0];
  const status = full ? "refunded" : "partially_refunded";
  const target = {
    orderId: "o1",
    status,
    paymentStatus: status,
    currency: "USD",
    amount: 2400,
    refundedAmount: order.refund.amount,
    items: order.items.map((item) => ({ ...item, refundedQuantity: 0 })),
    refundHistory: [
      {
        requestId: "r1",
        method: "historical",
        amount: order.refund.amount,
        refundedAt: Date.parse(order.refund.refundedAt),
      },
    ],
  };
  const migration = {
    orderId: "o1",
    status,
    paymentStatus: status,
    currency: "USD",
    amount: 2400,
    paidAt: order.payment.paidAt,
    historicalPayment: order.payment,
    historicalRefund: order.refund,
    items: order.items,
  };
  const observedAt = "2026-12-03T12:00:00.000Z";
  const options = { currency: "USD", priceBasis: "exclusive" };
  return {
    mappingVersion: "v1",
    sourceSnapshotRef: "snapshot",
    source,
    productOptions: options,
    knownTaxClasses: [],
    historicalRefunds: {
      sourceKey: manifest.sourceKey,
      payments: manifest.payments,
      refundObservations: manifest.refundObservations,
    },
    mappings: {
      variants: manifest.mappings.variants,
      customers: [],
      orders: [{ sourceOrderId: 10, targetOrderId: "o1" }],
      refunds: [
        {
          sourceOrderId: 10,
          targetOrderId: "o1",
          refunds: [{ sourceRefundId: 11, targetRequestId: "r1" }],
        },
      ],
    },
    targets: {
      products: [
        { csv: planWooProductCsv(source, options).csv, count: 1, unsupported: [], omissions: [] },
      ],
      catalogBindings: [
        { productId: 2, targetVariantId: "sand", sku: "SAND", observedAt, evidenceRef: "catalog" },
      ],
      taxRates: null,
      customers: [],
      orders: [target],
      payments: [],
      historicalOrderEvidence: [migration],
      orderBindings: [
        {
          sourceOrderId: 10,
          targetOrderId: "o1",
          targetCustomerId: null,
          observedAt,
          evidenceRef: "owner",
        },
      ],
    },
  };
}

void test("rehearses full and partial historical refunds with independent ledger and capture evidence", () => {
  for (const full of [false, true]) {
    const input = fixture(full);
    const report = rehearseWooMigration(input);
    assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
    assert.equal(report.canCutOver, false);
    for (const alter of [
      (value) => {
        value.targets.orders[0].refundHistory[0].method = "manual";
      },
      (value) => {
        value.targets.orders[0].items[0].refundedQuantity = 1;
      },
      (value) => {
        value.targets.historicalOrderEvidence[0].historicalPayment.reference = "other";
      },
      (value) => {
        value.mappings.refunds[0].targetOrderId = "other";
      },
      (value) => {
        value.targets.orderBindings[0].targetCustomerId = "other";
      },
      (value) => {
        value.historicalRefunds.refundObservations[0].status = "pending";
      },
    ]) {
      const changed = fixture(full);
      alter(changed);
      assert.equal(rehearseWooMigration(changed).localChecksPassed, false);
    }
  }
});

void test("reconciles ordinary and historical orders together without sharing evidence", () => {
  const input = fixture();
  const regular = structuredClone(input.source.orders[0]);
  Object.assign(regular, { id: 20, status: "processing", refunds: [] });
  input.source.orders.push(regular);
  input.mappings.orders.push({
    sourceOrderId: 20,
    targetOrderId: "o2",
    sourceStatus: "processing",
    expectedStatus: "processing",
  });
  input.targets.orders.push({
    orderId: "o2",
    status: "processing",
    paymentStatus: "paid",
    currency: "USD",
    amount: 2400,
    refundedAmount: 0,
    items: [{ variantId: "sand", quantity: 2, unitAmount: 1200, refundedQuantity: 0 }],
  });
  input.targets.payments.push({
    sourceOrderId: 20,
    kind: "provider",
    status: "paid",
    reference: "pi_regular",
    observedAt: "2026-12-03T12:00:00.000Z",
    currency: "USD",
    capturedAmount: 2400,
  });
  input.targets.orderBindings.push({
    sourceOrderId: 20,
    targetOrderId: "o2",
    targetCustomerId: null,
    observedAt: "2026-12-03T12:00:00.000Z",
    evidenceRef: "owner-2",
  });
  const report = rehearseWooMigration(input);
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  input.targets.payments[0].sourceOrderId = 10;
  assert.equal(rehearseWooMigration(input).localChecksPassed, false);
  input.targets.payments[0].sourceOrderId = 20;
  input.targets.payments[0].reference = input.historicalRefunds.payments[0].reference;
  assert.equal(rehearseWooMigration(input).localChecksPassed, false);
  input.targets.payments[0].reference = "pi_regular";
  input.mappings.orders[1].targetOrderId = "o1";
  assert.equal(rehearseWooMigration(input).localChecksPassed, false);
});

function mixedAdjustmentFixture() {
  const input = fixture();
  const baseOrder = structuredClone(input.source.orders[0]);
  const baseRefund = structuredClone(input.source.refunds[0]);
  const basePayment = structuredClone(input.historicalRefunds.payments[0]);
  const baseObservation = structuredClone(input.historicalRefunds.refundObservations[0]);
  for (const [id, kind] of [
    [20, "shipping"],
    [30, "tax"],
    [40, "discountTax"],
    [50, "shippingDiscountTax"],
  ]) {
    const order = structuredClone(baseOrder);
    const refund = structuredClone(baseRefund);
    const payment = structuredClone(basePayment);
    const observation = structuredClone(baseObservation);
    Object.assign(order, {
      id,
      transaction_id: "ch_" + id,
      refunds: [{ id: id + 1, total: "-6.00" }],
    });
    Object.assign(refund, { orderId: id });
    refund.data.id = id + 1;
    Object.assign(payment, {
      sourceOrderId: id,
      reference: "pi_" + id,
      sourceTransactionId: "ch_" + id,
    });
    Object.assign(observation, {
      sourceOrderId: id,
      sourceRefundId: id + 1,
      reference: "re_" + id,
    });
    if (kind === "shipping") {
      Object.assign(order, {
        total: "29.00",
        shipping_total: "5.00",
        shipping_lines: [
          {
            method_id: "flat_rate",
            method_title: "Flat rate",
            instance_id: 1,
            total: "5.00",
            total_tax: "0",
            taxes: [],
            meta_data: [],
          },
        ],
      });
      payment.capturedAmount = 2900;
    } else {
      const discounted = kind === "discountTax" || kind === "shippingDiscountTax";
      const tax = discounted ? "2.16" : "2.40";
      Object.assign(order, {
        total: discounted ? "23.76" : "26.40",
        total_tax: tax,
        prices_include_tax: false,
        tax_lines: [{ rate_id: 4, tax_total: tax, shipping_tax_total: "0", compound: false }],
      });
      Object.assign(order.line_items[0], {
        tax_class: "",
        subtotal_tax: "2.40",
        total_tax: tax,
        taxes: [{ id: 4, subtotal: "2.40", total: tax }],
      });
      payment.capturedAmount = discounted ? 2376 : 2640;
      if (discounted) {
        Object.assign(order, {
          discount_total: "2.40",
          discount_tax: "0.24",
          coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: "0.24" }],
        });
        order.line_items[0].total = "21.60";
      }
      if (kind === "shippingDiscountTax") {
        Object.assign(order, {
          total: "28.76",
          shipping_total: "5.00",
          shipping_tax: "0",
          shipping_lines: [
            {
              method_id: "flat_rate",
              method_title: "Flat rate",
              instance_id: 1,
              total: "5.00",
              total_tax: "0",
              taxes: [],
              meta_data: [],
            },
          ],
        });
        payment.capturedAmount += 500;
      }
    }
    input.source.orders.push(order);
    input.source.refunds.push(refund);
    input.historicalRefunds.payments.push(payment);
    input.historicalRefunds.refundObservations.push(observation);
    input.mappings.orders.push({ sourceOrderId: id, targetOrderId: "o" + id });
    input.mappings.refunds.push({
      sourceOrderId: id,
      targetOrderId: "o" + id,
      refunds: [{ sourceRefundId: id + 1, targetRequestId: "r" + id }],
    });
    input.targets.orderBindings.push({
      sourceOrderId: id,
      targetOrderId: "o" + id,
      targetCustomerId: null,
      observedAt: "2026-12-03T12:00:00.000Z",
      evidenceRef: "owner-" + id,
    });
  }
  Object.assign(input.historicalRefunds, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
    couponRules: [
      {
        sourceCode: "save10",
        targetCode: "SAVE10",
        discountType: "percent",
        ruleRevision: 3,
        freeShipping: false,
      },
    ],
  });
  const groups = planHistoricalRefundGroups({
    ...input.historicalRefunds,
    source: input.source,
    mappings: input.mappings,
  });
  input.targets.orders = [];
  input.targets.historicalOrderEvidence = [];
  for (const { plan } of groups) {
    for (const order of plan.request.orders) {
      const mapping = input.mappings.refunds.find((row) => row.sourceOrderId === order.sourceId);
      const status = "partially_refunded";
      const common = {
        orderId: mapping.targetOrderId,
        status,
        paymentStatus: status,
        currency: order.currency,
        amount: order.payment.capturedAmount,
      };
      input.targets.orders.push({
        ...common,
        refundedAmount: order.refund.amount,
        items: order.items.map((item) => ({ ...item, refundedQuantity: 0 })),
        refundHistory: [
          {
            requestId: mapping.refunds[0].targetRequestId,
            method: "historical",
            amount: order.refund.amount,
            refundedAt: Date.parse(order.refund.refundedAt),
          },
        ],
      });
      input.targets.historicalOrderEvidence.push({
        ...common,
        paidAt: order.payment.paidAt,
        historicalPayment: order.payment,
        historicalRefund: order.refund,
        historicalShipping: order.shipping,
        items: order.items,
        pricing: {
          adjustments: { taxBreakdown: order.tax },
          coupon: order.discount,
        },
      });
    }
  }
  return input;
}

void test("reconciles different historical adjustment shapes in one batch", () => {
  const input = mixedAdjustmentFixture();
  const report = rehearseWooMigration(input);
  assert.equal(report.localChecksPassed, true, JSON.stringify(report.checks));
  for (const alter of [
    (value) => {
      value.historicalRefunds.payments[1].reference = value.historicalRefunds.payments[0].reference;
    },
    (value) => {
      value.historicalRefunds.refundObservations[1].reference =
        value.historicalRefunds.refundObservations[0].reference;
    },
    (value) => {
      value.source.orders[1].total_tax = "1.00";
    },
    (value) => {
      value.targets.historicalOrderEvidence.push({ orderId: "unrelated" });
    },
    (value) => {
      value.targets.historicalOrderEvidence.find(
        (row) => row.orderId === "o40",
      ).pricing.coupon.code = "OTHER";
    },
    (value) => {
      value.targets.historicalOrderEvidence.find(
        (row) => row.orderId === "o30",
      ).pricing.adjustments.taxBreakdown.lines[0].taxes[0].rateId = "other";
    },
    (value) => {
      value.targets.historicalOrderEvidence.find(
        (row) => row.orderId === "o50",
      ).historicalShipping.amount = 501;
    },
  ]) {
    const changed = mixedAdjustmentFixture();
    alter(changed);
    assert.equal(rehearseWooMigration(changed).localChecksPassed, false);
  }
});

void test("reconciles 11.4.2 historical refund groups across adjusted shapes", () => {
  const input = mixedAdjustmentFixture();
  input.source.woocommerceVersion = "11.4.2";
  const manifest = { ...input.historicalRefunds, source: input.source, mappings: input.mappings };
  const groups = planHistoricalRefundGroups(manifest);
  assert.equal(
    groups.every(({ plan }) => plan.referenceVersion === "11.4.2"),
    true,
  );
  const report = reconcileHistoricalRefunds({
    manifest,
    mappings: input.mappings.refunds,
    targets: {
      orders: input.targets.orders,
      migrationEvidence: input.targets.historicalOrderEvidence,
    },
  });
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.matches, true, JSON.stringify(report));
  assert.equal(report.canCutOver, false);
});

void test("exports reviewed group previews without applying or exposing invalid inputs", () => {
  const input = mixedAdjustmentFixture();
  const manifest = { ...input.historicalRefunds, source: input.source, mappings: input.mappings };
  const directory = mkdtempSync(join(tmpdir(), "woo-refund-groups-"));
  const path = join(directory, "manifest.json");
  const script = fileURLToPath(
    new URL("./migration-historical-refund-groups.mjs", import.meta.url),
  );
  try {
    writeFileSync(path, JSON.stringify(manifest));
    const valid = spawnSync(process.execPath, [script, path], { encoding: "utf8" });
    assert.equal(valid.status, 0, valid.stderr);
    const result = JSON.parse(valid.stdout);
    assert.equal(result.referenceVersion, "11.4.1");
    assert.equal(result.canCutOver, false);
    assert.deepEqual(result.groups.map((group) => group.kind).sort(), [
      "adjusted",
      "shipping",
      "shipping_adjusted",
      "unadjusted",
    ]);
    assert.ok(result.groups.every((group) => group.request.apply === false));
    manifest.source.woocommerceVersion = "11.4.2";
    writeFileSync(path, JSON.stringify(manifest));
    const current = spawnSync(process.execPath, [script, path], { encoding: "utf8" });
    assert.equal(current.status, 0, current.stderr);
    assert.equal(JSON.parse(current.stdout).referenceVersion, "11.4.2");
    manifest.refundObservations[1].reference = manifest.refundObservations[0].reference;
    writeFileSync(path, JSON.stringify(manifest));
    const invalid = spawnSync(process.execPath, [script, path], { encoding: "utf8" });
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, "");
    assert.doesNotMatch(invalid.stderr, /manifest\.json|re_test_1/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

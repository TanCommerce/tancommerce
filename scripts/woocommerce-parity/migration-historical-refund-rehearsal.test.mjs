import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import { planHistoricalRefundedOrders } from "./migration-historical-refunded-orders.mjs";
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
  input.mappings.orders[1].targetOrderId = "o1";
  assert.equal(rehearseWooMigration(input).localChecksPassed, false);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalAdjustedTaxedFeeOrders } from "./migration-historical-adjusted-taxed-fee-orders.mjs";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";

function fixture(shippingTax = false) {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = input.source.orders[0];
  Object.assign(order, {
    total: shippingTax ? "32.59" : "32.09",
    total_tax: shippingTax ? "2.99" : "2.49",
    shipping_total: "5.00",
    shipping_tax: shippingTax ? "0.50" : "0",
    discount_total: "2.40",
    discount_tax: "0.24",
    coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: "0.24" }],
    shipping_lines: [
      {
        method_id: "flat_rate",
        method_title: "Standard",
        instance_id: 3,
        total: "5.00",
        total_tax: shippingTax ? "0.50" : "0",
        taxes: shippingTax ? [{ id: 4, total: "0.50", subtotal: "" }] : [],
        meta_data: [],
      },
    ],
    fee_lines: [
      {
        id: 42,
        name: "Handling",
        total: "3.00",
        total_tax: "0.33",
        tax_status: "taxable",
        tax_class: "fee",
        taxes: [{ id: 4, total: "0.33" }],
        meta_data: [],
      },
    ],
    tax_lines: [
      {
        rate_id: 4,
        tax_total: "2.49",
        shipping_tax_total: shippingTax ? "0.50" : "0",
        compound: false,
      },
    ],
  });
  Object.assign(order.line_items[0], {
    total: "21.60",
    tax_class: "",
    subtotal_tax: "2.40",
    total_tax: "2.16",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
  });
  Object.assign(input, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
    feeTaxClasses: [{ sourceTaxClass: "fee", targetTaxClass: "fee" }],
    targetShippingTaxClass: "",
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
  input.payments[0].capturedAmount = shippingTax ? 3259 : 3209;
  return input;
}

void test("reconciles shared rate across historical products, fees, discounts and shipping", () => {
  for (const shippingTax of [false, true]) {
    const input = fixture(shippingTax);
    const paid = planHistoricalPaidOrders(input);
    assert.ok(paid.request, JSON.stringify(paid.diagnostics));
    const result = paid.request.orders[0];
    assert.equal(result.shipping.amount, 500);
    assert.equal(result.discount.lineDiscounts[0].amount, 240);
    assert.equal(result.tax.lines[0].taxes[0].amount, 216);
    assert.equal(result.taxedFees.fees[0].taxes[0].amount, 33);
    assert.equal(Boolean(result.tax.shipping), shippingTax);
    Object.assign(input.source.orders[0], {
      status: "pending",
      date_paid: null,
      date_paid_gmt: null,
      transaction_id: "",
      payment_method: "",
      payment_method_title: "",
    });
    const unpaid = planHistoricalAdjustedTaxedFeeOrders(input);
    assert.deepEqual(unpaid.request.orders[0].taxedFees, result.taxedFees);
  }
  const current = fixture(true);
  current.source.woocommerceVersion = "11.4.2";
  Object.assign(current.source.orders[0], {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
  });
  assert.equal(planHistoricalAdjustedTaxedFeeOrders(current).referenceVersion, "11.4.2");
});

void test("rejects mismatched, duplicate, compound and unmapped historical taxes", () => {
  for (const alter of [
    (input) => {
      input.source.orders[0].tax_lines[0].tax_total = "2.48";
    },
    (input) => {
      input.source.orders[0].tax_lines[0].compound = true;
    },
    (input) => {
      input.source.orders[0].fee_lines[0].taxes.push({ id: 4, total: "0.33" });
    },
    (input) => {
      input.source.orders[0].total = "32.08";
    },
    (input) => {
      input.feeTaxClasses = [];
    },
    (input) => {
      input.taxRates = [];
    },
    (input) => {
      input.source.orders[0].line_items[0].total_tax = "2.17";
    },
  ]) {
    const input = fixture();
    alter(input);
    assert.equal(planHistoricalAdjustedTaxedFeeOrders(input).request, null);
  }
});

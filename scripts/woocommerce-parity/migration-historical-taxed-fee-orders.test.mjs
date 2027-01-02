import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalTaxedFeeOrders } from "./migration-historical-taxed-fee-orders.mjs";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";

function fixture() {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  Object.assign(input.source.orders[0], {
    total: "27.30",
    total_tax: "0.30",
    fee_lines: [
      {
        id: 42,
        name: "Handling",
        total: "3.00",
        total_tax: "0.30",
        tax_status: "taxable",
        tax_class: "fee",
        taxes: [{ id: 4, total: "0.30" }],
        meta_data: [],
      },
    ],
    tax_lines: [{ rate_id: 4, tax_total: "0.30", shipping_tax_total: "0", compound: false }],
  });
  Object.assign(input.source.orders[0].line_items[0], { tax_class: "", taxes: [] });
  input.payments[0].capturedAmount = 2730;
  input.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
  input.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  input.feeTaxClasses = [{ sourceTaxClass: "fee", targetTaxClass: "fee" }];
  return input;
}

void test("plans independently mapped fee tax for captured and pending orders", () => {
  const paid = planHistoricalPaidOrders(fixture());
  assert.deepEqual(paid.request.orders[0].taxedFees.fees[0].taxes, [
    { rateId: "rate-1", amount: 30 },
  ]);
  const input = fixture();
  Object.assign(input.source.orders[0], {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
  });
  assert.deepEqual(
    planHistoricalTaxedFeeOrders(input).request.orders[0].taxedFees,
    paid.request.orders[0].taxedFees,
  );
  input.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalTaxedFeeOrders(input).referenceVersion, "11.4.2");
});

void test("rejects compound, unmapped, inconsistent and mixed fee taxes", () => {
  for (const alter of [
    (input) => {
      input.source.orders[0].tax_lines[0].compound = true;
    },
    (input) => {
      input.taxRates = [];
    },
    (input) => {
      input.feeTaxClasses = [];
    },
    (input) => {
      input.taxClasses = [];
    },
    (input) => {
      input.source.orders[0].fee_lines[0].total_tax = "0.31";
    },
    (input) => {
      input.source.orders[0].total = "27.29";
    },
    (input) => {
      input.source.orders[0].shipping_total = "1.00";
    },
    (input) => {
      input.source.orders[0].fee_lines[0].taxes.push({ id: 4, total: "0.30" });
    },
  ]) {
    const input = fixture();
    alter(input);
    assert.equal(planHistoricalTaxedFeeOrders(input).request, null);
  }
});

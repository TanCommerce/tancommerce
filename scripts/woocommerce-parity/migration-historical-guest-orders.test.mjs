import assert from "node:assert/strict";
import { test } from "node:test";
import { planHistoricalGuestOrders } from "./migration-historical-guest-orders.mjs";

function fixture() {
  return {
    sourceKey: "woo-test",
    source: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "pending",
          customer_id: 0,
          currency: "USD",
          total: "24.00",
          discount_total: "0",
          discount_tax: "0",
          shipping_tax: "0",
          shipping_total: "0",
          total_tax: "0",
          refunds: [],
          fee_lines: [],
          shipping_lines: [],
          coupon_lines: [],
          prices_include_tax: false,
          date_created_gmt: "2026-12-01T12:00:00",
          date_paid: null,
          date_paid_gmt: null,
          transaction_id: "",
          payment_method: "",
          payment_method_title: "",
          billing: { email: "guest@example.test", first_name: "" },
          shipping: {},
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "24.00",
              total: "24.00",
              subtotal_tax: "0",
              total_tax: "0",
              meta_data: [],
            },
          ],
        },
      ],
    },
    mappings: {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
      customers: [],
    },
  };
}

void test("prepares only explicitly unpaid guest orders for native preview", () => {
  const plan = planHistoricalGuestOrders(fixture());
  assert.deepEqual(plan.request, {
    sourceKey: "woo-test",
    apply: false,
    orders: [
      {
        sourceId: 10,
        placedAt: "2026-12-01T12:00:00.000Z",
        currency: "USD",
        customerEmail: "guest@example.test",
        items: [{ variantId: "sand", quantity: 2, unitAmount: 1200 }],
      },
    ],
  });
  assert.equal(plan.canCutOver, false);
});

void test("preserves the reviewed 11.4.2 guest-order source version", () => {
  const input = fixture();
  input.source.woocommerceVersion = "11.4.2";
  const plan = planHistoricalGuestOrders(input);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.orders[0].sourceId, 10);
});

void test("blocks payments, accounts, adjustments and unmapped private data", () => {
  for (const change of [
    (order) => (order.customer_id = 7),
    (order) => (order.status = "processing"),
    (order) => (order.date_paid = "2026-12-01T12:00:00"),
    (order) => (order.transaction_id = "paid-ref"),
    (order) => (order.payment_method = "stripe"),
    (order) => (order.billing.address_1 = "Private street"),
    (order) => (order.shipping.city = "City"),
    (order) => (order.customer_note = "Leave at door"),
    (order) => (order.meta_data = [{ key: "x" }]),
    (order) => (order.line_items[0].meta_data = [{ key: "x" }]),
    (order) => (order.date_created_gmt = "2026-02-30T12:00:00"),
    (order) => (order.total_tax = "1.00"),
  ]) {
    const input = fixture();
    change(input.source.orders[0]);
    assert.equal(planHistoricalGuestOrders(input).request, null);
  }
});

void test("account imports require explicit one-to-one ownership mappings", async () => {
  const { planHistoricalAccountOrders } = await import("./migration-historical-guest-orders.mjs");
  const input = fixture();
  input.source.orders[0].customer_id = 7;
  input.mappings.customers = [{ sourceId: 7, targetId: "customer-7" }];
  input.accountOwners = [
    { sourceCustomerId: 7, targetCustomerId: "customer-7", shopperOwner: "shopper:first" },
  ];
  const plan = planHistoricalAccountOrders(input);
  assert.deepEqual(plan.request.orders[0].account, input.accountOwners[0]);
  input.source.orders[0].billing.email = "unrelated@example.test";
  assert.equal(
    planHistoricalAccountOrders(input).request.orders[0].account.shopperOwner,
    "shopper:first",
  );
  input.accountOwners[0].targetCustomerId = "different";
  assert.equal(planHistoricalAccountOrders(input).request, null);
  input.accountOwners.push({
    sourceCustomerId: 8,
    targetCustomerId: "customer-8",
    shopperOwner: "shopper:first",
  });
  assert.throws(() => planHistoricalAccountOrders(input), /duplicate account ownership/);
});

void test("prepares only reconciled untaxed historical shipping charges", async () => {
  const { planHistoricalShippingOrders } =
    await import("./migration-historical-shipping-orders.mjs");
  const input = fixture();
  const order = input.source.orders[0];
  order.total = "29.00";
  order.shipping_total = "5.00";
  order.shipping_lines = [
    {
      method_id: "flat_rate",
      method_title: "Standard",
      instance_id: 3,
      total: "5.00",
      total_tax: "0",
      taxes: [],
      meta_data: [],
    },
  ];
  const plan = planHistoricalShippingOrders(input);
  assert.deepEqual(plan.request.orders[0].shipping, {
    methodId: "flat_rate",
    methodTitle: "Standard",
    instanceId: "3",
    amount: 500,
  });
  assert.equal(plan.request.orders[0].account, null);
  assert.equal(order.total, "29.00");
  order.customer_id = 7;
  input.mappings.customers = [{ sourceId: 7, targetId: "customer-7" }];
  input.accountOwners = [
    { sourceCustomerId: 7, targetCustomerId: "customer-7", shopperOwner: "shopper:first" },
  ];
  assert.deepEqual(
    planHistoricalShippingOrders(input).request.orders[0].account,
    input.accountOwners[0],
  );
  order.customer_id = 0;
  order.total = "28.99";
  assert.equal(planHistoricalShippingOrders(input).request, null);
  order.total = "29.00";
  order.shipping_lines[0].total_tax = "1.00";
  assert.equal(planHistoricalShippingOrders(input).request, null);
  order.shipping_lines[0].total_tax = "0";
  order.shipping_lines[0].meta_data.push({ key: "unmapped" });
  assert.equal(planHistoricalShippingOrders(input).request, null);
});

void test("maps only fully reconciled historical exclusive tax allocations", async () => {
  const { planHistoricalTaxOrders } = await import("./migration-historical-tax-orders.mjs");
  const input = fixture();
  const order = input.source.orders[0];
  order.total = "26.40";
  order.total_tax = "2.40";
  order.tax_lines = [{ rate_id: 4, tax_total: "2.40", shipping_tax_total: "0", compound: false }];
  Object.assign(order.line_items[0], {
    tax_class: "",
    total_tax: "2.40",
    subtotal_tax: "2.40",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.40" }],
  });
  input.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
  input.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  const plan = planHistoricalTaxOrders(input);
  assert.deepEqual(plan.request.orders[0].tax, {
    lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 240 }] }],
  });
  order.tax_lines[0].tax_total = "2.39";
  assert.equal(planHistoricalTaxOrders(input).request, null);
  order.tax_lines[0].tax_total = "2.40";
  order.prices_include_tax = true;
  assert.equal(planHistoricalTaxOrders(input).request, null);
  order.prices_include_tax = false;
  input.taxRates = [];
  assert.equal(planHistoricalTaxOrders(input).request, null);
});

void test("maps a single verified coupon and rejects unbalanced discounts", async () => {
  const { planHistoricalDiscountOrders } =
    await import("./migration-historical-discount-orders.mjs");
  const input = fixture();
  const order = input.source.orders[0];
  order.total = "21.60";
  order.discount_total = "2.40";
  order.coupon_lines = [{ code: "save10", discount: "2.40", discount_tax: "0", meta_data: [] }];
  order.line_items[0].total = "21.60";
  input.couponRules = [
    {
      sourceCode: "save10",
      targetCode: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      freeShipping: false,
    },
  ];
  const plan = planHistoricalDiscountOrders(input);
  assert.deepEqual(plan.request.orders[0].discount, {
    code: "SAVE10",
    discountType: "percent",
    ruleRevision: 3,
    lineDiscounts: [{ variantId: "sand", amount: 240 }],
  });
  order.line_items[0].total = "21.61";
  assert.equal(planHistoricalDiscountOrders(input).request, null);
  order.line_items[0].total = "21.60";
  order.coupon_lines.push({ ...order.coupon_lines[0] });
  assert.equal(planHistoricalDiscountOrders(input).request, null);
});

void test("reconciles coupon tax reductions with exclusive line tax", async () => {
  const { planHistoricalDiscountTaxOrders } =
    await import("./migration-historical-discount-tax-orders.mjs");
  const input = fixture();
  const order = input.source.orders[0];
  order.total = "23.76";
  order.discount_total = "2.40";
  order.discount_tax = "0.24";
  order.total_tax = "2.16";
  order.coupon_lines = [{ code: "save10", discount: "2.40", discount_tax: "0.24" }];
  order.tax_lines = [{ rate_id: 4, tax_total: "2.16", shipping_tax_total: "0", compound: false }];
  Object.assign(order.line_items[0], {
    total: "21.60",
    tax_class: "",
    subtotal_tax: "2.40",
    total_tax: "2.16",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
  });
  input.couponRules = [
    {
      sourceCode: "save10",
      targetCode: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      freeShipping: false,
    },
  ];
  input.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
  input.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  const plan = planHistoricalDiscountTaxOrders(input);
  assert.equal(plan.request.orders[0].discount.lineDiscounts[0].amount, 240);
  assert.equal(plan.request.orders[0].tax.lines[0].taxes[0].amount, 216);
  order.discount_tax = "0.23";
  assert.equal(planHistoricalDiscountTaxOrders(input).request, null);
});

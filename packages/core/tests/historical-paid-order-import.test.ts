import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getStorage } from "@tanstack/cms-core/server";
import { buildOrderTaxReport } from "../src/tax-report.ts";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { guest, op, otherShopper, owner, staff, viewer } from "./checkout-fixture.ts";

const account = {
  sourceCustomerId: 7,
  targetCustomerId: "customer-7",
  shopperOwner: "shopper:first",
};
function input() {
  return {
    sourceKey: "woo-test",
    orders: [
      {
        sourceId: 10,
        placedAt: "2026-12-01T12:00:00.000Z",
        currency: "USD",
        customerEmail: "guest@example.test",
        account: null as typeof account | null,
        items: [{ variantId: "sand", quantity: 2, unitAmount: 1200 }],
        payment: {
          provider: "stripe",
          reference: "pi_test_1",
          sourceMethod: "stripe",
          sourceTransactionId: "ch_test_1",
          paidAt: "2026-12-01T12:01:00.000Z",
          observedAt: "2026-12-02T12:00:00.000Z",
          evidenceRef: "verified-1",
          capturedAmount: 2400,
          currency: "USD",
        },
      },
    ],
  };
}
const result = z.object({
  result: z.object({
    created: z.number(),
    unchanged: z.number(),
    mappings: z.array(z.object({ sourceId: z.number(), orderId: z.string() })),
  }),
});
function invoke(body: object, token = staff) {
  return op("tancommerceImportHistoricalPaidOrders", { token, method: "POST", input: body });
}

it.each([
  { refunded: false, lineTax: false, discount: false },
  { refunded: true, lineTax: false, discount: false },
  { refunded: false, lineTax: true, discount: false },
  { refunded: true, lineTax: true, discount: true },
  { refunded: false, lineTax: false, discount: true },
])("imports independently verified taxed shipping %s", async ({ refunded, lineTax, discount }) => {
  const fixture = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(z.object({ line_items: z.array(z.object({}).loose()) }).loose()),
        })
        .loose(),
      payments: z.array(z.object({ capturedAmount: z.number() }).loose()),
    })
    .loose()
    .parse(JSON.parse(readFileSync(fixture, "utf8")));
  const order = manifest.source.orders[0];
  Object.assign(order, {
    total: "29.50",
    shipping_total: "5.00",
    shipping_tax: "0.50",
    total_tax: "0.50",
    shipping_lines: [
      {
        method_id: "flat_rate",
        method_title: "Flat rate",
        instance_id: 1,
        total: "5.00",
        total_tax: "0.50",
        taxes: [{ id: 4, total: "0.50", subtotal: "" }],
        meta_data: [],
      },
    ],
    tax_lines: [{ rate_id: 4, tax_total: "0", shipping_tax_total: "0.50", compound: false }],
  });
  Object.assign(order.line_items[0], {
    tax_class: "",
    subtotal_tax: "0",
    total_tax: "0",
    taxes: [],
  });
  const lineTaxAmount = lineTax ? (discount ? 216 : 240) : 0;
  if (lineTax) {
    const amount = discount ? "2.16" : "2.40";
    Object.assign(order.line_items[0], {
      subtotal_tax: "2.40",
      total_tax: amount,
      taxes: [{ id: 4, subtotal: "2.40", total: amount }],
    });
    Object.assign(order, {
      tax_lines: [{ rate_id: 4, tax_total: amount, shipping_tax_total: "0.50", compound: false }],
    });
  }
  if (discount) {
    Object.assign(order, {
      discount_total: "2.40",
      discount_tax: lineTax ? "0.24" : "0",
      coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: lineTax ? "0.24" : "0" }],
    });
    Object.assign(order.line_items[0], { total: "21.60" });
    Object.assign(manifest, {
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
  }
  const total = 2950 - (discount ? 240 : 0) + lineTaxAmount;
  Object.assign(order, {
    total: (total / 100).toFixed(2),
    total_tax: ((50 + lineTaxAmount) / 100).toFixed(2),
  });
  Object.assign(manifest, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
    targetShippingTaxClass: "",
  });
  manifest.payments[0].capturedAmount = total;
  if (refunded) {
    Object.assign(order, { refunds: [{ id: 11, total: "-6.00" }] });
    Object.assign(manifest, {
      source: {
        ...manifest.source,
        refunds: [
          {
            orderId: 10,
            data: {
              id: 11,
              amount: "6.00",
              date_created_gmt: "2026-12-02T12:00:00",
              line_items: [],
              reason: "",
              meta_data: [],
            },
          },
        ],
      },
      refundObservations: [
        {
          sourceOrderId: 10,
          sourceRefundId: 11,
          provider: "stripe",
          reference: "re_test_1",
          evidenceRef: "refund-verified-1",
          refundedAt: "2026-12-02T12:00:00.000Z",
          observedAt: "2026-12-03T12:00:00.000Z",
          amount: 600,
          currency: "USD",
          status: "succeeded",
        },
      ],
    });
  }
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-taxed-shipping-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/" +
          (refunded
            ? "migration-historical-shipping-adjusted-refunded-orders.mjs"
            : "migration-historical-paid-orders.mjs"),
        import.meta.url,
      ),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: total,
      pricingSnapshot: {
        adjustments: {
          shipping: 500,
          tax: 50 + lineTaxAmount,
          taxBreakdown: {
            shipping: {
              taxClass: "",
              netAmount: 500,
              taxAmount: 50,
              grossAmount: 550,
              taxes: [{ rateId: "rate-1", amount: 50 }],
            },
          },
        },
      },
    });
    const changed = z
      .object({
        orders: z.array(
          z
            .object({
              tax: z
                .object({
                  shipping: z
                    .object({ taxes: z.array(z.object({ amount: z.number() }).loose()) })
                    .loose(),
                })
                .loose(),
            })
            .loose(),
        ),
      })
      .parse(plan.request);
    changed.orders[0].tax.shipping.taxes[0].amount = 51;
    expect((await invoke({ ...plan.request, orders: changed.orders, apply: true })).status).toBe(
      403,
    );
    expect((await invoke({ ...plan.request, apply: true })).status).toBe(200);
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    writeFileSync(
      path,
      JSON.stringify({
        manifest,
        mappings: [{ sourceOrderId: 10, targetOrderId: id }],
        targets: [target],
      }),
    );
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-historical-payments.mjs",
        import.meta.url,
      ),
    );
    const comparison = spawnSync(process.execPath, [reconcile, path], { encoding: "utf8" });
    expect(comparison.status, comparison.stdout + comparison.stderr).toBe(0);
    const report = z.object({ matches: z.boolean() }).parse(JSON.parse(comparison.stdout));
    expect(report.matches).toBe(true);
    const alteredTarget = z
      .object({
        pricing: z
          .object({
            adjustments: z
              .object({
                taxBreakdown: z
                  .object({
                    shipping: z
                      .object({ taxes: z.array(z.object({ amount: z.number() }).loose()) })
                      .loose(),
                  })
                  .loose(),
              })
              .loose(),
          })
          .loose(),
      })
      .loose()
      .parse(target);
    alteredTarget.pricing.adjustments.taxBreakdown.shipping.taxes[0].amount = 51;
    writeFileSync(
      path,
      JSON.stringify({
        manifest,
        mappings: [{ sourceOrderId: 10, targetOrderId: id }],
        targets: [alteredTarget],
      }),
    );
    const mismatch = spawnSync(process.execPath, [reconcile, path], { encoding: "utf8" });
    expect(mismatch.status).toBe(1);
    expect(mismatch.stdout).toContain("shipping_tax_evidence");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("imports the reviewed Woo plan without creating checkout or changing stock", async () => {
  const script = fileURLToPath(
    new URL(
      "../../../scripts/woocommerce-parity/migration-historical-paid-orders.mjs",
      import.meta.url,
    ),
  );
  const manifest = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const plan = z
    .object({
      request: z.object({
        sourceKey: z.string(),
        orders: z.array(z.unknown()),
        apply: z.boolean(),
      }),
    })
    .parse(JSON.parse(execFileSync(process.execPath, [script, manifest], { encoding: "utf8" })));
  const storage = await getStorage();
  const stock = await storage.getDocument("product_variant", "sand");
  const preview = await invoke(plan.request);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const id = result.parse(await preview.json()).result.mappings[0].orderId;
  expect(await storage.getDocument("order", id)).toBeNull();
  const applied = await invoke({ ...plan.request, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(result.parse(await applied.json()).result).toMatchObject({ created: 1, unchanged: 0 });
  const saved = await storage.getDocument("order", id);
  expect(saved?.doc).toMatchObject({
    status: "paid",
    paymentStatus: "paid",
    paidAt: "2026-12-01T12:01:00.000Z",
    fulfillmentStatus: "exception",
    amount: 2400,
    published: false,
    historicalPayment: { reference: "pi_test_1", capturedAmount: 2400 },
  });
  expect(saved?.doc.providerPaymentKey).toBeFalsy();
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect((await storage.getDocument("product_variant", "sand"))?.doc).toEqual(stock?.doc);
  const retry = await invoke({ ...plan.request, apply: true });
  expect(retry.status, await retry.clone().text()).toBe(200);
  expect(result.parse(await retry.json()).result).toMatchObject({ created: 0, unchanged: 1 });
  const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
    token: staff,
    input: { orderId: id },
  });
  expect(evidence.status, await evidence.clone().text()).toBe(200);
  const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-paid-reconcile-"));
  try {
    const comparison = join(directory, "comparison.json");
    writeFileSync(
      comparison,
      JSON.stringify({
        manifest: JSON.parse(readFileSync(manifest, "utf8")),
        mappings: [{ sourceOrderId: 10, targetOrderId: id }],
        targets: [target],
      }),
    );
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-historical-payments.mjs",
        import.meta.url,
      ),
    );
    const report = z
      .object({ matches: z.boolean(), matched: z.number(), canCutOver: z.boolean() })
      .parse(
        JSON.parse(execFileSync(process.execPath, [reconcile, comparison], { encoding: "utf8" })),
      );
    expect(report).toMatchObject({ matches: true, matched: 1, canCutOver: false });
    const source = z
      .object({ source: z.unknown(), mappings: z.object({ variants: z.unknown() }) })
      .parse(JSON.parse(readFileSync(manifest, "utf8")));
    writeFileSync(
      comparison,
      JSON.stringify({
        source: source.source,
        mappings: {
          variants: source.mappings.variants,
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "processing",
              targetOrderId: id,
              expectedStatus: "paid",
            },
          ],
        },
        targets: [target],
      }),
    );
    const financials = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-order-financials.mjs",
        import.meta.url,
      ),
    );
    const financialReport = z
      .object({ matches: z.boolean() })
      .parse(
        JSON.parse(execFileSync(process.execPath, [financials, comparison], { encoding: "utf8" })),
      );
    expect(financialReport.matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rejects unverified, inconsistent, duplicate and conflicting payment evidence", async () => {
  const body = input();
  expect((await invoke({ ...body, apply: true }, viewer)).status).toBe(403);
  for (const changes of [
    { reference: "pi_other" },
    { evidenceRef: "other" },
    { capturedAmount: 2399 },
    { currency: "EUR" },
    { paidAt: "2026-11-01T12:01:00.000Z" },
    { observedAt: "2026-11-01T12:01:00.000Z" },
  ]) {
    const response = await invoke({
      ...body,
      apply: true,
      orders: [{ ...body.orders[0], payment: { ...body.orders[0].payment, ...changes } }],
    });
    expect(response.status).not.toBe(200);
  }
  const storage = await getStorage();
  expect(
    (await storage.queryDocuments({ collections: ["order"], publishedOnly: false })).items,
  ).toHaveLength(0);
  const responses = await Promise.all([
    invoke({ ...body, apply: true }),
    invoke({ ...body, apply: true }),
  ]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  const results = await Promise.all(
    responses.map(async (response) => result.parse(await response.json()).result),
  );
  expect(results.reduce((sum, row) => sum + row.created, 0)).toBe(1);
  expect(
    (await invoke({ ...body, apply: true, orders: [{ ...body.orders[0], sourceId: 11 }] })).status,
  ).toBe(409);
  expect(
    (
      await invoke({
        ...body,
        apply: true,
        orders: [{ ...body.orders[0], customerEmail: "changed@example.test" }],
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await invoke({
        ...body,
        apply: true,
        orders: [
          { ...body.orders[0], items: [{ variantId: "sand", quantity: 1, unitAmount: 2400 }] },
        ],
      })
    ).status,
  ).toBe(403);
});

it("binds paid account history only to the verified owner", async () => {
  const body = input();
  body.orders[0].account = { ...account, shopperOwner: "shopper:second" };
  expect((await invoke({ ...body, apply: true })).status).toBe(403);
  body.orders[0].account = account;
  const response = await invoke({ ...body, apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  expect((await op("tancommerceGetMyOrder", { token: owner, input: { orderId: id } })).status).toBe(
    200,
  );
  for (const token of [otherShopper, guest]) {
    expect((await op("tancommerceGetMyOrder", { token, input: { orderId: id } })).status).toBe(404);
  }
});

it("imports verified paid shipping through its separate grant and reconciles totals", async () => {
  const manifestPath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(
            z
              .object({
                total: z.string(),
                shipping_total: z.string(),
                shipping_lines: z.array(z.unknown()),
              })
              .loose(),
          ),
        })
        .loose(),
      payments: z.array(z.object({ capturedAmount: z.number() }).loose()),
    })
    .loose()
    .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const order = manifest.source.orders[0];
  order.total = "29.00";
  order.shipping_total = "5.00";
  order.shipping_lines = [
    {
      method_id: "flat_rate",
      method_title: "Flat rate",
      instance_id: 1,
      total: "5.00",
      total_tax: "0",
      taxes: [],
      meta_data: [],
    },
  ];
  manifest.payments[0].capturedAmount = 2900;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-paid-shipping-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/migration-historical-paid-orders.mjs",
        import.meta.url,
      ),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: 2900,
      historicalShipping: { methodId: "flat_rate", amount: 500 },
      pricingSnapshot: {
        subtotal: 2400,
        adjustments: { shipping: 500, discount: 0, tax: 0 },
        payableAmount: 2900,
      },
    });
    expect((await invoke({ ...plan.request, apply: true })).status).toBe(200);
    const invalid = z
      .object({
        orders: z.array(z.object({ shipping: z.object({ amount: z.number() }).loose() }).loose()),
      })
      .parse(plan.request);
    invalid.orders[0].shipping.amount = 600;
    expect((await invoke({ ...plan.request, orders: invalid.orders, apply: true })).status).toBe(
      403,
    );
    expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("imports paid exclusive tax with separately authorized rate allocations", async () => {
  const manifestPath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(
            z
              .object({
                total: z.string(),
                total_tax: z.string(),
                line_items: z.array(z.object({}).loose()),
              })
              .loose(),
          ),
        })
        .loose(),
      payments: z.array(z.object({ capturedAmount: z.number() }).loose()),
    })
    .loose()
    .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const order = manifest.source.orders[0];
  order.total = "26.40";
  order.total_tax = "2.40";
  order.tax_lines = [{ rate_id: 4, tax_total: "2.40", shipping_tax_total: "0", compound: false }];
  Object.assign(order.line_items[0], {
    tax_class: "",
    total_tax: "2.40",
    subtotal_tax: "2.40",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.40" }],
  });
  manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
  manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  manifest.payments[0].capturedAmount = 2640;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-paid-tax-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/migration-historical-paid-orders.mjs",
        import.meta.url,
      ),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: 2640,
      pricingSnapshot: {
        subtotal: 2400,
        payableAmount: 2640,
        adjustments: {
          tax: 240,
          taxBreakdown: {
            priceBasis: "exclusive",
            lines: [{ variantId: "sand", netAmount: 2400, taxAmount: 240, grossAmount: 2640 }],
          },
        },
      },
    });
    expect((await invoke({ ...plan.request, apply: true })).status).toBe(200);
    const invalid = z
      .object({
        orders: z.array(
          z
            .object({
              tax: z.object({
                lines: z.array(
                  z
                    .object({
                      taxes: z.array(z.object({ rateId: z.string(), amount: z.number() })),
                    })
                    .loose(),
                ),
              }),
            })
            .loose(),
        ),
      })
      .parse(plan.request);
    invalid.orders[0].tax.lines[0].taxes[0].rateId = "unverified-rate";
    expect((await invoke({ ...plan.request, orders: invalid.orders, apply: true })).status).toBe(
      403,
    );
    invalid.orders[0].tax.lines[0].taxes[0].rateId = "rate-1";
    invalid.orders[0].tax.lines[0].taxes.push({ rateId: "rate-1", amount: 1 });
    expect((await invoke({ ...plan.request, orders: invalid.orders, apply: true })).status).toBe(
      409,
    );
    expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("imports captured shipping and line tax only after combined authorization", async () => {
  const fixture = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(z.object({ line_items: z.array(z.object({}).loose()) }).loose()),
        })
        .loose(),
      payments: z.array(z.object({ capturedAmount: z.number() }).loose()),
    })
    .loose()
    .parse(JSON.parse(readFileSync(fixture, "utf8")));
  const order = manifest.source.orders[0];
  Object.assign(order, {
    total: "31.40",
    total_tax: "2.40",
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
    tax_lines: [{ rate_id: 4, tax_total: "2.40", shipping_tax_total: "0", compound: false }],
  });
  Object.assign(order.line_items[0], {
    tax_class: "",
    total_tax: "2.40",
    subtotal_tax: "2.40",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.40" }],
  });
  Object.assign(manifest, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
  });
  manifest.payments[0].capturedAmount = 3140;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-shipping-tax-"));
  try {
    const path = join(directory, "manifest.json");
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/migration-historical-paid-orders.mjs",
        import.meta.url,
      ),
    );
    writeFileSync(path, JSON.stringify(manifest));
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: 3140,
      historicalShipping: { amount: 500 },
      pricingSnapshot: { adjustments: { shipping: 500, tax: 240 }, payableAmount: 3140 },
    });
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    const comparison = join(directory, "comparison.json");
    writeFileSync(
      comparison,
      JSON.stringify({
        manifest,
        mappings: [{ sourceOrderId: 10, targetOrderId: id }],
        targets: [target],
      }),
    );
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-historical-payments.mjs",
        import.meta.url,
      ),
    );
    const report = z
      .object({ matches: z.boolean(), matched: z.number() })
      .parse(
        JSON.parse(execFileSync(process.execPath, [reconcile, comparison], { encoding: "utf8" })),
      );
    expect(report).toMatchObject({ matches: true, matched: 1 });
    const altered = z
      .object({
        orders: z.array(z.object({ shipping: z.object({ amount: z.number() }).loose() }).loose()),
      })
      .parse(plan.request);
    altered.orders[0].shipping.amount = 501;
    expect((await invoke({ ...plan.request, orders: altered.orders, apply: true })).status).toBe(
      403,
    );
    Object.assign(order, { shipping_tax: "0.50" });
    writeFileSync(path, JSON.stringify(manifest));
    expect(spawnSync(process.execPath, [script, path]).status).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function verifyPaidCoupon(withTax: boolean) {
  const manifestPath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(
            z
              .object({
                total: z.string(),
                total_tax: z.string(),
                discount_total: z.string(),
                discount_tax: z.string(),
                line_items: z.array(z.object({ total: z.string() }).loose()),
                coupon_lines: z.array(z.unknown()),
              })
              .loose(),
          ),
        })
        .loose(),
      payments: z.array(z.object({ capturedAmount: z.number() }).loose()),
      mappings: z.object({ variants: z.unknown() }).loose(),
    })
    .loose()
    .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const order = manifest.source.orders[0];
  order.total = withTax ? "23.76" : "21.60";
  order.discount_total = "2.40";
  order.discount_tax = withTax ? "0.24" : "0";
  order.coupon_lines = [{ code: "save10", discount: "2.40", discount_tax: order.discount_tax }];
  order.line_items[0].total = "21.60";
  manifest.couponRules = [
    {
      sourceCode: "save10",
      targetCode: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      freeShipping: false,
    },
  ];
  if (withTax) {
    order.total_tax = "2.16";
    order.tax_lines = [{ rate_id: 4, tax_total: "2.16", shipping_tax_total: "0", compound: false }];
    Object.assign(order.line_items[0], {
      tax_class: "",
      subtotal_tax: "2.40",
      total_tax: "2.16",
      taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
    });
    manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
    manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  }
  manifest.payments[0].capturedAmount = withTax ? 2376 : 2160;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-paid-coupon-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/migration-historical-paid-orders.mjs",
        import.meta.url,
      ),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: withTax ? 2376 : 2160,
      pricingSnapshot: {
        subtotal: 2400,
        adjustments: { discount: 240, tax: withTax ? 216 : 0 },
        coupon: { code: "SAVE10", discount: 240, ruleRevision: 3 },
      },
    });
    const parsed = z
      .object({
        orders: z.array(
          z
            .object({
              discount: z.object({ code: z.string() }).loose(),
            })
            .loose(),
        ),
      })
      .parse(plan.request);
    parsed.orders[0].discount.code = "OTHER";
    expect((await invoke({ ...plan.request, orders: parsed.orders, apply: true })).status).toBe(
      403,
    );
    expect((await invoke({ ...plan.request, apply: true })).status).toBe(200);
    expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    writeFileSync(
      path,
      JSON.stringify({
        source: manifest.source,
        mappings: {
          variants: manifest.mappings.variants,
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "processing",
              targetOrderId: id,
              expectedStatus: "paid",
            },
          ],
        },
        targets: [target],
      }),
    );
    const reconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-order-financials.mjs",
        import.meta.url,
      ),
    );
    expect(
      z
        .object({ matches: z.boolean() })
        .parse(JSON.parse(execFileSync(process.execPath, [reconcile, path], { encoding: "utf8" })))
        .matches,
    ).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("imports a paid historical coupon through its own grant", () => verifyPaidCoupon(false));
it("imports paid coupon and tax through the combined grant", () => verifyPaidCoupon(true));

async function verifyHistoricalRefund(
  full: boolean,
  withShipping = false,
  adjustment?: "tax" | "discount" | "discountTax",
) {
  const manifestPath = fileURLToPath(
    new URL("../../../scripts/woocommerce-parity/fixtures/historical-paid.json", import.meta.url),
  );
  const manifest = z
    .object({
      source: z
        .object({
          orders: z.array(
            z
              .object({
                status: z.string(),
                refunds: z.array(z.unknown()),
                total: z.string(),
                shipping_total: z.string(),
                shipping_lines: z.array(z.unknown()),
                line_items: z.array(z.object({ total: z.string() }).loose()),
              })
              .loose(),
          ),
        })
        .loose(),
    })
    .loose()
    .and(z.object({ payments: z.array(z.object({ capturedAmount: z.number() }).loose()) }).loose())
    .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const order = manifest.source.orders[0];
  if (withShipping) {
    order.total = "29.00";
    order.shipping_total = "5.00";
    order.shipping_lines = [
      {
        method_id: "flat_rate",
        method_title: "Flat rate",
        instance_id: 1,
        total: "5.00",
        total_tax: "0",
        taxes: [],
        meta_data: [],
      },
    ];
    manifest.payments[0].capturedAmount = 2900;
  }
  if (adjustment) {
    const hasDiscount = adjustment !== "tax";
    const hasTax = adjustment !== "discount";
    const net = hasDiscount ? "21.60" : "24.00";
    const tax = hasDiscount ? "2.16" : "2.40";
    if (hasDiscount) {
      Object.assign(order, {
        discount_total: "2.40",
        discount_tax: hasTax ? "0.24" : "0",
        coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: hasTax ? "0.24" : "0" }],
      });
      order.line_items[0].total = net;
      Object.assign(manifest, {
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
    }
    if (hasTax) {
      Object.assign(order, {
        total_tax: tax,
        tax_lines: [{ rate_id: 4, tax_total: tax, shipping_tax_total: "0", compound: false }],
      });
      Object.assign(order.line_items[0], {
        tax_class: "",
        subtotal_tax: "2.40",
        total_tax: tax,
        taxes: [{ id: 4, subtotal: "2.40", total: tax }],
      });
      Object.assign(manifest, {
        taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
        taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
      });
    }
    order.total = adjustment === "tax" ? "26.40" : adjustment === "discount" ? "21.60" : "23.76";
    manifest.payments[0].capturedAmount =
      adjustment === "tax" ? 2640 : adjustment === "discount" ? 2160 : 2376;
    if (withShipping) {
      order.total = (manifest.payments[0].capturedAmount / 100 + 5).toFixed(2);
      manifest.payments[0].capturedAmount += 500;
    }
  }
  const refundedAmount = full ? manifest.payments[0].capturedAmount : 600;
  const refundTotal = full ? (refundedAmount / 100).toFixed(2) : "6.00";
  order.status = full ? "refunded" : "processing";
  order.refunds = [{ id: 11, total: "-" + refundTotal }];
  manifest.source.refunds = [
    {
      orderId: 10,
      data: {
        id: 11,
        amount: refundTotal,
        date_created_gmt: "2026-12-02T12:00:00",
        line_items: [],
        reason: "",
        meta_data: [],
      },
    },
  ];
  manifest.refundObservations = [
    {
      sourceOrderId: 10,
      sourceRefundId: 11,
      provider: "stripe",
      reference: "re_test_1",
      evidenceRef: "refund-verified-1",
      refundedAt: "2026-12-02T12:00:00.000Z",
      observedAt: "2026-12-03T12:00:00.000Z",
      amount: refundedAmount,
      currency: "USD",
      status: "succeeded",
    },
  ];
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-refunded-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const script = fileURLToPath(
      new URL(
        adjustment && withShipping
          ? "../../../scripts/woocommerce-parity/migration-historical-shipping-adjusted-refunded-orders.mjs"
          : adjustment
            ? "../../../scripts/woocommerce-parity/migration-historical-adjusted-refunded-orders.mjs"
            : withShipping
              ? "../../../scripts/woocommerce-parity/migration-historical-shipping-refunded-orders.mjs"
              : "../../../scripts/woocommerce-parity/migration-historical-refunded-orders.mjs",
        import.meta.url,
      ),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(JSON.parse(execFileSync(process.execPath, [script, path], { encoding: "utf8" })));
    const storage = await getStorage();
    const stock = await storage.getDocument("product_variant", "sand");
    const preview = await invoke(plan.request);
    expect(preview.status, await preview.clone().text()).toBe(200);
    const id = result.parse(await preview.json()).result.mappings[0].orderId;
    expect(await storage.getDocument("order", id)).toBeNull();
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const saved = await storage.getDocument("order", id);
    expect(saved?.doc).toMatchObject({
      status: full ? "refunded" : "partially_refunded",
      paymentStatus: full ? "refunded" : "partially_refunded",
      refundedAmount,
      fulfillmentStatus: "exception",
      historicalRefund: { sourceRefundId: 11, reference: "re_test_1" },
      refundLedger: {
        entries: [{ method: "historical", status: "recorded", amount: refundedAmount }],
      },
    });
    expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
    if (withShipping) {
      expect(saved?.doc).toMatchObject({
        amount: manifest.payments[0].capturedAmount,
        historicalShipping: { methodId: "flat_rate", amount: 500 },
        pricingSnapshot: {
          adjustments: { shipping: 500 },
          payableAmount: manifest.payments[0].capturedAmount,
        },
      });
      const altered = z
        .object({
          orders: z.array(z.object({ shipping: z.object({ amount: z.number() }).loose() }).loose()),
        })
        .parse(plan.request);
      altered.orders[0].shipping.amount = 501;
      expect((await invoke({ ...plan.request, orders: altered.orders, apply: true })).status).toBe(
        403,
      );
    }
    if (adjustment) {
      expect(saved?.doc).toMatchObject({
        amount: manifest.payments[0].capturedAmount,
        pricingSnapshot: {
          adjustments: {
            discount: adjustment === "tax" ? 0 : 240,
            tax: adjustment === "tax" ? 240 : adjustment === "discount" ? 0 : 216,
          },
        },
      });
      const changed = structuredClone(plan.request);
      const changedOrder = z
        .object({
          tax: z
            .object({
              lines: z.array(
                z.object({ taxes: z.array(z.object({ rateId: z.string() }).loose()) }).loose(),
              ),
            })
            .loose()
            .optional(),
          discount: z.object({ code: z.string() }).loose().optional(),
        })
        .loose()
        .parse(changed.orders[0]);
      if (changedOrder.tax) {
        changedOrder.tax.lines[0].taxes[0].rateId = "unverified-rate";
      } else if (changedOrder.discount) {
        changedOrder.discount.code = "OTHER";
      }
      changed.orders[0] = changedOrder;
      expect((await invoke({ ...changed, apply: true })).status).toBe(403);
    }
    expect((await storage.getDocument("product_variant", "sand"))?.doc).toEqual(stock?.doc);
    expect((await invoke({ ...plan.request, apply: true })).status).toBe(200);
    const detail = await op("tancommerceGetAdminOrder", { token: staff, input: { orderId: id } });
    expect(detail.status, await detail.clone().text()).toBe(200);
    const target = z
      .object({
        result: z
          .object({
            refundHistory: z.array(
              z.object({
                requestId: z.string(),
                method: z.string(),
                amount: z.number(),
                refundedAt: z.number(),
              }),
            ),
          })
          .loose(),
      })
      .parse(await detail.json()).result;
    expect(target.refundHistory[0].method).toBe("historical");
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const financialTarget = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    const paymentComparison = join(directory, "payment-comparison.json");
    writeFileSync(
      paymentComparison,
      JSON.stringify({
        manifest,
        mappings: [{ sourceOrderId: 10, targetOrderId: id }],
        targets: [financialTarget],
      }),
    );
    const paymentReconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-historical-payments.mjs",
        import.meta.url,
      ),
    );
    expect(
      z.object({ matches: z.boolean() }).parse(
        JSON.parse(
          execFileSync(process.execPath, [paymentReconcile, paymentComparison], {
            encoding: "utf8",
          }),
        ),
      ).matches,
    ).toBe(true);
    const refundComparison = join(directory, "refund-comparison.json");
    const refundReconcile = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/reconcile-historical-refunds.mjs",
        import.meta.url,
      ),
    );
    const refundInputs = {
      manifest,
      mappings: [
        {
          sourceOrderId: 10,
          targetOrderId: id,
          refunds: [{ sourceRefundId: 11, targetRequestId: target.refundHistory[0].requestId }],
        },
      ],
      targets: { orders: [target], migrationEvidence: [financialTarget] },
    };
    writeFileSync(refundComparison, JSON.stringify(refundInputs));
    expect(
      z.object({ matches: z.boolean(), canCutOver: z.boolean() }).parse(
        JSON.parse(
          execFileSync(process.execPath, [refundReconcile, refundComparison], {
            encoding: "utf8",
          }),
        ),
      ),
    ).toMatchObject({ matches: true, canCutOver: false });
    const altered = structuredClone(refundInputs);
    altered.targets.orders[0].refundHistory[0].method = "manual";
    writeFileSync(refundComparison, JSON.stringify(altered));
    const rejected = spawnSync(process.execPath, [refundReconcile, refundComparison], {
      encoding: "utf8",
    });
    expect(rejected.status).toBe(1);
    expect(rejected.stdout).toContain("refund_ledger");
    if (adjustment) {
      const alteredEvidence = z
        .object({
          pricing: z
            .object({
              adjustments: z
                .object({
                  taxBreakdown: z
                    .object({
                      lines: z.array(
                        z
                          .object({ taxes: z.array(z.object({ rateId: z.string() }).loose()) })
                          .loose(),
                      ),
                    })
                    .loose()
                    .optional(),
                })
                .loose(),
              coupon: z.object({ code: z.string() }).loose().optional(),
            })
            .loose(),
        })
        .loose()
        .parse(financialTarget);
      if (alteredEvidence.pricing.adjustments.taxBreakdown) {
        alteredEvidence.pricing.adjustments.taxBreakdown.lines[0].taxes[0].rateId = "other";
      } else if (alteredEvidence.pricing.coupon) {
        alteredEvidence.pricing.coupon.code = "OTHER";
      }
      writeFileSync(
        paymentComparison,
        JSON.stringify({
          manifest,
          mappings: [{ sourceOrderId: 10, targetOrderId: id }],
          targets: [alteredEvidence],
        }),
      );
      const mismatch = spawnSync(process.execPath, [paymentReconcile, paymentComparison], {
        encoding: "utf8",
      });
      expect(mismatch.status).toBe(1);
      expect(mismatch.stdout).toContain(
        adjustment === "discount" ? "coupon_evidence" : "tax_evidence",
      );
    }
    const parsed = z.object({ source: z.unknown() }).parse(manifest);
    const sourcePath = join(directory, "source.json");
    const mappingPath = join(directory, "mappings.json");
    const targetPath = join(directory, "targets.json");
    writeFileSync(sourcePath, JSON.stringify(parsed.source));
    writeFileSync(
      mappingPath,
      JSON.stringify([
        {
          sourceOrderId: 10,
          targetOrderId: id,
          refunds: [{ sourceRefundId: 11, targetRequestId: target.refundHistory[0].requestId }],
        },
      ]),
    );
    writeFileSync(targetPath, JSON.stringify([target]));
    const reconcile = fileURLToPath(
      new URL("../../../scripts/woocommerce-parity/reconcile-refunds.mjs", import.meta.url),
    );
    const comparison = spawnSync(
      process.execPath,
      [reconcile, sourcePath, mappingPath, targetPath],
      { encoding: "utf8" },
    );
    expect(comparison.status, comparison.stdout + comparison.stderr).toBe(0);
    expect(z.object({ matches: z.boolean() }).parse(JSON.parse(comparison.stdout)).matches).toBe(
      true,
    );
    const invalid = z
      .object({
        orders: z.array(
          z
            .object({
              refund: z.object({ evidenceRef: z.string() }).loose(),
            })
            .loose(),
        ),
      })
      .parse(plan.request);
    invalid.orders[0].refund.evidenceRef = "unverified";
    expect((await invoke({ ...plan.request, orders: invalid.orders, apply: true })).status).toBe(
      403,
    );
    const duplicate = z
      .object({
        orders: z.array(
          z
            .object({
              sourceId: z.number(),
              payment: z.object({ reference: z.string(), sourceTransactionId: z.string() }).loose(),
            })
            .loose(),
        ),
      })
      .parse(plan.request).orders[0];
    duplicate.sourceId = 12;
    duplicate.payment.reference = "pi_test_2";
    duplicate.payment.sourceTransactionId = "ch_test_2";
    expect((await invoke({ ...plan.request, orders: [duplicate], apply: true })).status).toBe(409);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("imports and reconciles a partial historical refund without moving money", () =>
  verifyHistoricalRefund(false));
it("imports and reconciles a full historical refund without moving money", () =>
  verifyHistoricalRefund(true));
it("imports a partial historical refund with independently verified shipping", () =>
  verifyHistoricalRefund(false, true));
it("imports a full historical refund with independently verified shipping", () =>
  verifyHistoricalRefund(true, true));
it.each(["tax", "discount", "discountTax"] as const)(
  "imports a historical refund with independently verified %s",
  (adjustment) => verifyHistoricalRefund(false, false, adjustment),
);
it.each(["tax", "discount", "discountTax"] as const)(
  "imports a full historical refund with independently verified %s",
  (adjustment) => verifyHistoricalRefund(true, false, adjustment),
);
it.each(["tax", "discount", "discountTax"] as const)(
  "imports and reconciles a partial historical shipping refund with %s",
  (adjustment) => verifyHistoricalRefund(false, true, adjustment),
);
it.each(["tax", "discount", "discountTax"] as const)(
  "imports and reconciles a full historical shipping refund with %s",
  (adjustment) => verifyHistoricalRefund(true, true, adjustment),
);

it("imports independently authorized captured untaxed fees and rejects mixed adjustments", async () => {
  const body = input();
  const order = {
    ...body.orders[0],
    fees: [{ id: "42", name: "Handling", amount: 300 }],
    payment: { ...body.orders[0].payment, capturedAmount: 2700 },
  };
  const request = { ...body, orders: [order], apply: true };
  expect((await invoke(request, viewer)).status).toBe(403);
  expect(
    (
      await invoke({
        ...request,
        orders: [{ ...order, fees: [{ id: "42", name: "Handling", amount: 301 }] }],
      })
    ).status,
  ).toBe(403);
  expect((await invoke({ ...request, orders: [{ ...order, refund: {} }] })).status).toBe(400);
  const mismatch = { ...order, payment: { ...order.payment, capturedAmount: 2699 } };
  expect((await invoke({ ...request, orders: [mismatch] })).status).toBe(409);
  const response = await invoke(request);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 2700,
    paymentStatus: "paid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      adjustments: {
        fees: [{ id: "42", name: "Handling", amount: 300, taxAmount: 0, grossAmount: 300 }],
      },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect(result.parse(await (await invoke(request)).json()).result).toMatchObject({
    created: 0,
    unchanged: 1,
  });
});

it("requires a combined capture, shipping and fee grant", async () => {
  const body = input();
  const shipping = { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 };
  const order = {
    ...body.orders[0],
    shipping,
    fees: [{ id: "42", name: "Handling", amount: 300 }],
    payment: { ...body.orders[0].payment, capturedAmount: 3200 },
  };
  const request = { ...body, orders: [order], apply: true };
  expect((await invoke(request, viewer)).status).toBe(403);
  expect(
    (await invoke({ ...request, orders: [{ ...order, shipping: { ...shipping, amount: 501 } }] }))
      .status,
  ).toBe(403);
  expect(
    (
      await invoke({
        ...request,
        orders: [{ ...order, fees: [{ id: "42", name: "Handling", amount: 301 }] }],
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await invoke({
        ...request,
        orders: [{ ...order, payment: { ...order.payment, capturedAmount: 3199 } }],
      })
    ).status,
  ).toBe(409);
  const response = await invoke(request);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 3200,
    historicalShipping: shipping,
    paymentStatus: "paid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      payableAmount: 3200,
      adjustments: { shipping: 500, fees: [{ id: "42", amount: 300, taxAmount: 0 }] },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect(result.parse(await (await invoke(request)).json()).result).toMatchObject({
    created: 0,
    unchanged: 1,
  });
});

it("requires independently verified captured fee tax allocations", async () => {
  const body = input();
  const taxedFees = {
    fees: [
      {
        id: "42",
        name: "Handling",
        amount: 300,
        taxClass: "fee",
        taxes: [{ rateId: "rate-1", amount: 30 }],
      },
    ],
    lines: [{ variantId: "sand", taxClass: "" }],
  };
  const order = {
    ...body.orders[0],
    taxedFees,
    payment: { ...body.orders[0].payment, capturedAmount: 2730 },
  };
  expect((await invoke({ ...body, orders: [order] }, viewer)).status).toBe(403);
  expect(
    (
      await invoke({
        ...body,
        orders: [{ ...order, payment: { ...order.payment, capturedAmount: 2729 } }],
      })
    ).status,
  ).toBe(409);
  const response = await invoke({ ...body, orders: [order], apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 2730,
    paymentStatus: "paid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      adjustments: {
        tax: 30,
        fees: [{ id: "42", taxAmount: 30 }],
        taxBreakdown: { taxAmount: 30 },
      },
    },
  });
  const saved = await storage.getDocument("order", id);
  const report = buildOrderTaxReport({
    orders: [
      {
        orderId: id,
        placedAt: order.placedAt,
        currency: order.currency,
        status: "paid",
        refundedAmount: 0,
        pricingSnapshot: saved?.doc.pricingSnapshot,
      },
    ],
    startDate: "2026-12-01",
    endDate: "2026-12-01",
    timeZone: "UTC",
  });
  expect(report).toMatchObject({
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: 30 }],
    byDateAndRate: [{ rateId: "rate-1", taxAmount: 30 }],
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
});

it("imports captured adjusted fee taxes only with a combined grant and matching capture", async () => {
  const body = input();
  const order = {
    ...body.orders[0],
    shipping: { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 },
    discount: {
      code: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      lineDiscounts: [{ variantId: "sand", amount: 240 }],
    },
    tax: {
      lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 216 }] }],
      shipping: { taxClass: "", taxes: [{ rateId: "rate-1", amount: 50 }] },
    },
    taxedFees: {
      fees: [
        {
          id: "42",
          name: "Handling",
          amount: 300,
          taxClass: "fee",
          taxes: [{ rateId: "rate-1", amount: 33 }],
        },
      ],
      lines: [{ variantId: "sand", taxClass: "" }],
    },
    payment: { ...body.orders[0].payment, capturedAmount: 3259 },
  };
  expect(
    (
      await invoke({
        ...body,
        orders: [{ ...order, shipping: { ...order.shipping, amount: 501 } }],
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await invoke({
        ...body,
        orders: [{ ...order, payment: { ...order.payment, capturedAmount: 3258 } }],
      })
    ).status,
  ).toBe(409);
  const response = await invoke({ ...body, orders: [order], apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  const saved = await (await getStorage()).getDocument("order", id);
  expect(saved?.doc).toMatchObject({
    amount: 3259,
    paymentStatus: "paid",
    pricingSnapshot: {
      payableAmount: 3259,
      adjustments: { tax: 299, shipping: 500, discount: 240, fees: [{ taxAmount: 33 }] },
    },
  });
  const report = buildOrderTaxReport({
    orders: [
      {
        orderId: id,
        placedAt: order.placedAt,
        currency: order.currency,
        status: "paid",
        refundedAmount: 0,
        pricingSnapshot: saved?.doc.pricingSnapshot,
      },
    ],
    startDate: "2026-12-01",
    endDate: "2026-12-01",
    timeZone: "UTC",
  });
  expect(report).toMatchObject({
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: 299 }],
  });
  expect(
    result.parse(await (await invoke({ ...body, orders: [order], apply: true })).json()).result,
  ).toMatchObject({ created: 0, unchanged: 1 });
});

it("records an independently authorized amount-only refund with taxed fees and adjustments", async () => {
  const body = input();
  const order = {
    ...body.orders[0],
    shipping: { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 },
    discount: {
      code: "SAVE10",
      discountType: "percent",
      ruleRevision: 3,
      lineDiscounts: [{ variantId: "sand", amount: 240 }],
    },
    tax: {
      lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 216 }] }],
      shipping: { taxClass: "", taxes: [{ rateId: "rate-1", amount: 50 }] },
    },
    taxedFees: {
      fees: [
        {
          id: "42",
          name: "Handling",
          amount: 300,
          taxClass: "fee",
          taxes: [{ rateId: "rate-1", amount: 33 }],
        },
      ],
      lines: [{ variantId: "sand", taxClass: "" }],
    },
    payment: { ...body.orders[0].payment, capturedAmount: 3259 },
    refund: {
      sourceRefundId: 11,
      reference: "re_test_1",
      evidenceRef: "refund-verified-1",
      refundedAt: "2026-12-02T12:00:00.000Z",
      observedAt: "2026-12-03T12:00:00.000Z",
      amount: 600,
      currency: "USD",
    },
  };
  expect(
    (await invoke({ ...body, orders: [{ ...order, refund: { ...order.refund, amount: 601 } }] }))
      .status,
  ).toBe(403);
  expect(
    (
      await invoke({
        ...body,
        orders: [{ ...order, payment: { ...order.payment, capturedAmount: 3258 } }],
      })
    ).status,
  ).toBe(409);
  const response = await invoke({ ...body, orders: [order], apply: true });
  expect(response.status, await response.clone().text()).toBe(200);
  const id = result.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 3259,
    paymentStatus: "partially_refunded",
    fulfillmentStatus: "exception",
    pricingSnapshot: { payableAmount: 3259, adjustments: { tax: 299, fees: [{ taxAmount: 33 }] } },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect(
    result.parse(await (await invoke({ ...body, orders: [order], apply: true })).json()).result,
  ).toMatchObject({ created: 0, unchanged: 1 });
});

it.each([false, true])(
  "requires a combined untaxed fee refund grant with shipping %s",
  async (withShipping) => {
    const body = input();
    const order = {
      ...body.orders[0],
      fees: [{ id: "42", name: "Handling", amount: 300 }],
      ...(withShipping
        ? {
            shipping: {
              methodId: "flat_rate",
              methodTitle: "Standard",
              instanceId: "3",
              amount: 500,
            },
          }
        : null),
      payment: { ...body.orders[0].payment, capturedAmount: withShipping ? 3200 : 2700 },
      refund: {
        sourceRefundId: 11,
        reference: "re_test_1",
        evidenceRef: "refund-verified-1",
        refundedAt: "2026-12-02T12:00:00.000Z",
        observedAt: "2026-12-03T12:00:00.000Z",
        amount: 600,
        currency: "USD",
      },
    };
    expect(
      (await invoke({ ...body, orders: [{ ...order, fees: [{ ...order.fees[0], amount: 301 }] }] }))
        .status,
    ).toBe(403);
    const response = await invoke({ ...body, orders: [order], apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const id = result.parse(await response.json()).result.mappings[0].orderId;
    const saved = await (await getStorage()).getDocument("order", id);
    expect(saved?.doc).toMatchObject({
      amount: order.payment.capturedAmount,
      paymentStatus: "partially_refunded",
      fulfillmentStatus: "exception",
      pricingSnapshot: { adjustments: { fees: [{ id: "42", taxAmount: 0 }] } },
    });
    expect(
      result.parse(await (await invoke({ ...body, orders: [order], apply: true })).json()).result,
    ).toMatchObject({ created: 0, unchanged: 1 });
  },
);

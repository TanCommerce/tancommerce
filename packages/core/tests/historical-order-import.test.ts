import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

const scriptPath = (name: string) =>
  fileURLToPath(new URL("../../../scripts/woocommerce-parity/" + name, import.meta.url));

const resultSchema = z.object({
  result: z.object({
    status: z.enum(["ready", "imported"]),
    created: z.number(),
    unchanged: z.number(),
    mappings: z.array(z.object({ sourceId: z.number(), orderId: z.string() })),
  }),
});

function fixture() {
  return {
    sourceKey: "woo-test",
    orders: [
      {
        sourceId: 10,
        placedAt: "2026-12-01T12:00:00.000Z",
        currency: "USD",
        items: [{ variantId: "sand", quantity: 2, unitAmount: 1200 }],
      },
    ],
  };
}

function invoke(input: object, token = staff) {
  return op("tancommerceImportHistoricalGuestOrders", { token, method: "POST", input });
}

it("previews and imports an unpaid private order without checkout or inventory effects", async () => {
  const input = fixture();
  const preview = await invoke(input);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const planned = resultSchema.parse(await preview.json()).result;
  const orderId = planned.mappings[0].orderId;
  const storage = await getStorage();
  expect(await storage.getDocument("order", orderId)).toBeNull();
  const variant = await storage.getDocument("product_variant", "sand");
  const applied = await invoke({ ...input, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(resultSchema.parse(await applied.json()).result).toMatchObject({
    created: 1,
    unchanged: 0,
  });
  const saved = await storage.getDocument("order", orderId);
  expect(saved?.doc).toMatchObject({
    published: false,
    status: "pending",
    paymentStatus: "unpaid",
    fulfillmentStatus: "exception",
    amount: 2400,
    currency: "USD",
    migrationIdentity: { sourceKey: "woo-test", sourceOrderId: 10 },
    items: [{ productId: "mug", variantId: "sand", quantity: 2, unitAmount: 1200 }],
  });
  expect(await storage.getDocument("checkout_attempt", orderId)).toBeNull();
  expect((await storage.getDocument("product_variant", "sand"))?.doc).toEqual(variant?.doc);
  const retry = await invoke({ ...input, apply: true });
  expect(retry.status, await retry.clone().text()).toBe(200);
  expect(resultSchema.parse(await retry.json()).result).toMatchObject({ created: 0, unchanged: 1 });
  input.orders[0].items[0].quantity = 3;
  expect((await invoke({ ...input, apply: true })).status).toBe(409);
  if (!saved) {
    throw new Error("Missing imported order.");
  }
  await commitDocument(
    "order",
    orderId,
    { ...saved.doc, customerNote: "Staff edit" },
    {
      ctx: systemContext("Verify historical import conflict detection"),
      expectedRevision: z.int().positive().parse(saved.doc._revision),
    },
  );
  expect((await invoke({ ...fixture(), apply: true })).status).toBe(409);
});

it("rejects unauthorized sources, variants, actors and duplicate rows before writing", async () => {
  for (const [input, token] of [
    [fixture(), viewer],
    [{ ...fixture(), sourceKey: "other-store" }, staff],
    [
      {
        ...fixture(),
        orders: [
          { ...fixture().orders[0], items: [{ variantId: "eur", quantity: 1, unitAmount: 1 }] },
        ],
      },
      staff,
    ],
    [{ ...fixture(), orders: [fixture().orders[0], fixture().orders[0]] }, staff],
  ] as const) {
    const response = await invoke({ ...input, apply: true }, token);
    expect(response.status, await response.clone().text()).not.toBe(200);
  }
  const storage = await getStorage();
  const rows = await storage.queryDocuments({ collections: ["order"], publishedOnly: false });
  expect(rows.items).toHaveLength(0);
});

it("serializes concurrent retries", async () => {
  const responses = await Promise.all([
    invoke({ ...fixture(), apply: true }),
    invoke({ ...fixture(), apply: true }),
  ]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  const results = await Promise.all(
    responses.map(async (response) => resultSchema.parse(await response.json()).result),
  );
  expect(results.map((result) => result.created).reduce((a, b) => a + b, 0)).toBe(1);
  expect(results.map((result) => result.unchanged).reduce((a, b) => a + b, 0)).toBe(1);
});

it("imports the reviewed Woo plan through the staff API", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-historical-order-"));
  try {
    const manifest = join(directory, "source.json");
    writeFileSync(
      manifest,
      JSON.stringify({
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
              billing: { email: "guest@example.test" },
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
      }),
    );
    const script = fileURLToPath(
      new URL(
        "../../../scripts/woocommerce-parity/migration-historical-guest-orders.mjs",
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
      .parse(JSON.parse(execFileSync(process.execPath, [script, manifest], { encoding: "utf8" })));
    const response = await invoke({ ...plan.request, apply: true });
    expect(response.status, await response.clone().text()).toBe(200);
    const result = resultSchema.parse(await response.json()).result;
    const storage = await getStorage();
    expect((await storage.getDocument("order", result.mappings[0].orderId))?.doc).toMatchObject({
      customerEmail: "guest@example.test",
      amount: 2400,
      paymentStatus: "unpaid",
    });
    const orderId = result.mappings[0].orderId;
    const admin = await op("tancommerceGetAdminOrder", { token: staff, input: { orderId } });
    expect(admin.status, await admin.clone().text()).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await admin.json()).result;
    const input = z
      .object({ source: z.unknown(), mappings: z.unknown() })
      .parse(JSON.parse(readFileSync(manifest, "utf8")));
    const path = (name: string) => join(directory, name + ".json");
    for (const [name, data] of Object.entries({
      source: input.source,
      mappings: input.mappings,
      targets: [target],
      orders: [
        {
          sourceOrderId: 10,
          sourceStatus: "pending",
          targetOrderId: orderId,
          expectedStatus: "pending",
        },
      ],
    })) {
      writeFileSync(path(name), JSON.stringify(data));
    }
    const planOutput = execFileSync(
      process.execPath,
      [scriptPath("migration-order-plan.mjs"), path("source"), path("mappings")],
      { encoding: "utf8" },
    );
    writeFileSync(path("plan"), planOutput);
    const report = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath("reconcile-orders.mjs"), path("plan"), path("orders"), path("targets")],
        { encoding: "utf8" },
      ),
    ) as unknown;
    expect(z.object({ matches: z.boolean(), matched: z.int() }).parse(report)).toMatchObject({
      matches: true,
      matched: 1,
    });
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const financialTarget = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    writeFileSync(path("financial-targets"), JSON.stringify([financialTarget]));
    writeFileSync(
      path("financial-manifest"),
      JSON.stringify({
        source: input.source,
        mappings: {
          ...z.object({}).passthrough().parse(input.mappings),
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "pending",
              targetOrderId: orderId,
              expectedStatus: "pending",
            },
          ],
        },
        targets: [financialTarget],
      }),
    );
    const financialReport = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath("reconcile-order-financials.mjs"), path("financial-manifest")],
        { encoding: "utf8" },
      ),
    ) as unknown;
    expect(z.object({ matches: z.boolean() }).parse(financialReport).matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const invokeAccount = (body: object, token = staff) =>
  op("tancommerceImportHistoricalAccountOrders", { token, method: "POST", input: body });
it("isolates imported account orders and exports only the verified owner's data", async () => {
  const input = {
    ...fixture(),
    orders: [
      {
        ...fixture().orders[0],
        customerEmail: "not-an-identity@example.test",
        account: {
          sourceCustomerId: 7,
          targetCustomerId: "customer-7",
          shopperOwner: "shopper:first",
        },
      },
    ],
  };
  const denied = await invokeAccount({
    ...input,
    apply: true,
    orders: [
      {
        ...input.orders[0],
        account: { ...input.orders[0].account, shopperOwner: "shopper:second" },
      },
    ],
  });
  expect(denied.status).toBe(403);
  expect((await invokeAccount({ ...input, apply: true }, viewer)).status).toBe(403);
  const applied = await invokeAccount({ ...input, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  const id = resultSchema.parse(await applied.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  const saved = await storage.getDocument("order", id);
  expect(saved?.doc).toMatchObject({
    shopperKind: "account",
    paymentStatus: "unpaid",
    published: false,
  });
  expect(saved?.doc.migrationShopperKey).toEqual(expect.any(String));
  expect(JSON.stringify(saved?.doc)).not.toContain("shopper:first");
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect((await invokeAccount({ ...input, apply: true })).status).toBe(200);
  const { owner, otherShopper, guest } = await import("./checkout-fixture.ts");
  const detail = await op("tancommerceGetMyOrder", { token: owner, input: { orderId: id } });
  expect(detail.status, await detail.clone().text()).toBe(200);
  for (const token of [otherShopper, guest]) {
    expect((await op("tancommerceGetMyOrder", { token, input: { orderId: id } })).status).toBe(404);
    const list = await op("tancommerceListMyOrders", { token, input: {} });
    expect(list.status).toBe(200);
    expect(await list.text()).not.toContain(id);
    expect(
      (await op("tancommerceListMyOrderNotes", { token, input: { orderId: id } })).status,
    ).toBe(404);
  }
  const list = await op("tancommerceListMyOrders", { token: owner, input: { limit: 1 } });
  expect(list.status, await list.clone().text()).toBe(200);
  expect(await list.text()).toContain(id);
  const exported = await op("tancommerceExportMyCommerceDataPage", {
    token: owner,
    method: "POST",
    input: {},
  });
  expect(exported.status, await exported.clone().text()).toBe(200);
  expect(await exported.text()).toContain(id);
  expect((await invoke({ ...fixture(), apply: true })).status).toBe(409);
});

it("paginates checkout and migrated account orders without omissions", async () => {
  const { owner, setItem, confirmShopper, context } = await import("./checkout-fixture.ts");
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const storage = await getStorage();
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: "CHECKOUT-1",
      currency: "USD",
      amount: 1200,
      items: [{ productId: "mug", variantId: "sand", quantity: 1, unitAmount: 1200 }],
      status: "pending",
      paymentStatus: "unpaid",
      fulfillmentStatus: "exception",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  const account = {
    sourceCustomerId: 7,
    targetCustomerId: "customer-7",
    shopperOwner: "shopper:first",
  };
  const orders = [10, 11].map((sourceId) => ({ ...fixture().orders[0], sourceId, account }));
  const imported = await invokeAccount({ sourceKey: "woo-test", orders, apply: true });
  expect(imported.status, await imported.clone().text()).toBe(200);
  const ids = resultSchema.parse(await imported.json()).result.mappings.map((row) => row.orderId);
  const pageSchema = z.object({
    result: z.object({
      items: z.array(z.object({ orderId: z.string() })),
      nextCursor: z.string().nullable(),
    }),
  });
  const found: Array<string> = [];
  let cursor: string | null = null;
  do {
    const response = await op("tancommerceListMyOrders", {
      token: owner,
      input: { limit: 1, ...(cursor ? { cursor } : null) },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const page = pageSchema.parse(await response.json()).result;
    found.push(...page.items.map((item) => item.orderId));
    cursor = page.nextCursor;
    expect(found.length).toBeLessThanOrEqual(3);
  } while (cursor);
  expect(found).toEqual([checkout.id, ...ids.sort()]);
  expect(await storage.getDocument("checkout_attempt", ids[0])).toBeNull();
});

const run = (body: object, token = staff) =>
  op("tancommerceImportHistoricalShippingOrders", { token, method: "POST", input: body });
const invokeAdjusted = (body: object, token = staff) =>
  op("tancommerceImportHistoricalShippingAdjustedOrders", { token, method: "POST", input: body });

it.each([false, true])("imports taxed unpaid shipping with product tax=%s", async (lineTax) => {
  const shipping = { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 };
  const tax = {
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        taxes: lineTax ? [{ rateId: "rate-1", amount: 240 }] : [],
      },
    ],
    shipping: { taxClass: "", taxes: [{ rateId: "rate-1", amount: 50 }] },
  };
  const input = {
    ...fixture(),
    orders: [{ ...fixture().orders[0], account: null, shipping, tax }],
    apply: true,
  };
  expect(
    (
      await invokeAdjusted({
        ...input,
        orders: [
          {
            ...input.orders[0],
            tax: {
              ...tax,
              shipping: { ...tax.shipping, taxes: [{ rateId: "other", amount: 50 }] },
            },
          },
        ],
      })
    ).status,
  ).toBe(403);
  const response = await invokeAdjusted(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = resultSchema.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: lineTax ? 3190 : 2950,
    pricingSnapshot: {
      adjustments: {
        tax: lineTax ? 290 : 50,
        shipping: 500,
        taxBreakdown: {
          shipping: { taxClass: "", netAmount: 500, taxAmount: 50, grossAmount: 550 },
        },
      },
    },
  });
  expect((await invokeAdjusted(input)).status).toBe(200);
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
});

it.each(["tax", "discount", "discountTax"] as const)(
  "imports unpaid shipping with separately authorized %s",
  async (kind) => {
    const shipping = {
      methodId: "flat_rate",
      methodTitle: "Standard",
      instanceId: "3",
      amount: 500,
    };
    const discount =
      kind === "tax"
        ? undefined
        : {
            code: "SAVE10",
            discountType: "percent",
            ruleRevision: 3,
            lineDiscounts: [{ variantId: "sand", amount: 240 }],
          };
    const tax =
      kind === "discount"
        ? undefined
        : {
            lines: [
              {
                variantId: "sand",
                taxClass: "",
                taxes: [{ rateId: "rate-1", amount: discount ? 216 : 240 }],
              },
            ],
          };
    const account = {
      sourceCustomerId: 7,
      targetCustomerId: "customer-7",
      shopperOwner: "shopper:first",
    };
    const input = {
      ...fixture(),
      orders: [
        {
          ...fixture().orders[0],
          account,
          shipping,
          ...(discount ? { discount } : null),
          ...(tax ? { tax } : null),
        },
      ],
    };
    expect((await invokeAdjusted(input, viewer)).status).toBe(403);
    expect(
      (
        await invokeAdjusted({
          ...input,
          orders: [{ ...input.orders[0], shipping: { ...shipping, amount: 501 } }],
        })
      ).status,
    ).toBe(403);
    expect(
      (await invokeAdjusted({ ...input, orders: [{ ...fixture().orders[0], shipping }] })).status,
    ).toBe(400);
    const preview = await invokeAdjusted(input);
    expect(preview.status, await preview.clone().text()).toBe(200);
    const id = resultSchema.parse(await preview.json()).result.mappings[0].orderId;
    const storage = await getStorage();
    const stock = await storage.getDocument("product_variant", "sand");
    expect(await storage.getDocument("order", id)).toBeNull();
    const applied = await invokeAdjusted({ ...input, apply: true });
    expect(applied.status, await applied.clone().text()).toBe(200);
    const total = 2900 - (discount ? 240 : 0) + (tax ? (discount ? 216 : 240) : 0);
    expect((await storage.getDocument("order", id))?.doc).toMatchObject({
      amount: total,
      historicalShipping: shipping,
      status: "pending",
      paymentStatus: "unpaid",
      fulfillmentStatus: "exception",
      pricingSnapshot: {
        payableAmount: total,
        adjustments: {
          shipping: 500,
          discount: discount ? 240 : 0,
          tax: tax ? (discount ? 216 : 240) : 0,
        },
      },
    });
    expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
    expect((await storage.getDocument("product_variant", "sand"))?.doc).toEqual(stock?.doc);
    expect((await invokeAdjusted({ ...input, apply: true })).status).toBe(200);
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    const directory = mkdtempSync(join(tmpdir(), "tancommerce-shipping-adjusted-evidence-"));
    try {
      const path = join(directory, "manifest.json");
      const taxAmount = tax ? (discount ? "2.16" : "2.40") : "0";
      const discountTax = tax && discount ? "0.24" : "0";
      writeFileSync(
        path,
        JSON.stringify({
          source: {
            woocommerceVersion: "11.4.1",
            currencyDecimals: { USD: 2 },
            orders: [
              {
                id: 10,
                status: "pending",
                currency: "USD",
                prices_include_tax: false,
                total: (total / 100).toFixed(2),
                discount_total: discount ? "2.40" : "0",
                discount_tax: discountTax,
                shipping_total: "5.00",
                shipping_tax: "0",
                total_tax: taxAmount,
                refunds: [],
                fee_lines: [],
                shipping_lines: [{ total: "5.00", total_tax: "0" }],
                coupon_lines: discount ? [{ discount: "2.40", discount_tax: discountTax }] : [],
                line_items: [
                  {
                    product_id: 2,
                    variation_id: 0,
                    quantity: 2,
                    subtotal: "24.00",
                    total: discount ? "21.60" : "24.00",
                    subtotal_tax: tax ? "2.40" : "0",
                    total_tax: taxAmount,
                  },
                ],
              },
            ],
          },
          mappings: {
            variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
            orders: [
              {
                sourceOrderId: 10,
                sourceStatus: "pending",
                targetOrderId: id,
                expectedStatus: "pending",
              },
            ],
          },
          targets: [target],
        }),
      );
      const report: unknown = JSON.parse(
        execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), path], {
          encoding: "utf8",
        }),
      );
      expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(
      (
        await op("tancommerceGetMyOrder", {
          token: (await import("./checkout-fixture.ts")).owner,
          input: { orderId: id },
        })
      ).status,
    ).toBe(200);
  },
);

it("imports only explicitly authorized untaxed historical shipping and verifies its financial evidence", async () => {
  const shipping = { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 };
  const account = {
    sourceCustomerId: 7,
    targetCustomerId: "customer-7",
    shopperOwner: "shopper:first",
  };
  const input = {
    sourceKey: "woo-test",
    orders: [{ ...fixture().orders[0], account, shipping }],
    apply: true,
  };
  expect((await run(input, viewer)).status).toBe(403);
  expect(
    (
      await run({
        ...input,
        orders: [{ ...input.orders[0], shipping: { ...shipping, methodId: "other" } }],
      })
    ).status,
  ).toBe(403);
  const applied = await run(input);
  expect(applied.status, await applied.clone().text()).toBe(200);
  const id = resultSchema.parse(await applied.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 2900,
    historicalShipping: shipping,
    status: "pending",
    paymentStatus: "unpaid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      subtotal: 2400,
      payableAmount: 2900,
      adjustments: { shipping: 500, discount: 0, tax: 0 },
    },
  });
  expect((await run(input)).status).toBe(200);
  expect(
    (
      await run({
        ...input,
        orders: [{ ...input.orders[0], shipping: { ...shipping, amount: 501 } }],
      })
    ).status,
  ).toBe(409);
  const { owner, otherShopper } = await import("./checkout-fixture.ts");
  expect((await op("tancommerceGetMyOrder", { token: owner, input: { orderId: id } })).status).toBe(
    200,
  );
  expect(
    (await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId: id } })).status,
  ).toBe(404);
  const guestImport = await run({
    ...input,
    orders: [{ ...input.orders[0], sourceId: 11, account: null }],
  });
  expect(guestImport.status, await guestImport.clone().text()).toBe(200);
  const guestId = resultSchema.parse(await guestImport.json()).result.mappings[0].orderId;
  expect(
    (await op("tancommerceGetMyOrder", { token: owner, input: { orderId: guestId } })).status,
  ).toBe(404);
  const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
    token: staff,
    input: { orderId: id },
  });
  expect(evidence.status, await evidence.clone().text()).toBe(200);
  const financialTarget = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
  expect(
    z
      .object({
        amount: z.literal(2900),
        pricing: z.object({
          adjustments: z.object({ shipping: z.literal(500) }),
        }),
      })
      .safeParse(financialTarget).success,
  ).toBe(true);
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-shipping-evidence-"));
  try {
    const manifest = join(directory, "manifest.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        source: {
          woocommerceVersion: "11.4.1",
          currencyDecimals: { USD: 2 },
          orders: [
            {
              id: 10,
              status: "pending",
              currency: "USD",
              prices_include_tax: false,
              total: "29.00",
              discount_total: "0",
              discount_tax: "0",
              shipping_total: "5.00",
              shipping_tax: "0",
              total_tax: "0",
              refunds: [],
              fee_lines: [],
              coupon_lines: [],
              shipping_lines: [{ total: "5.00", total_tax: "0" }],
              line_items: [
                {
                  product_id: 2,
                  variation_id: 0,
                  quantity: 2,
                  subtotal: "24.00",
                  total: "24.00",
                  subtotal_tax: "0",
                  total_tax: "0",
                },
              ],
            },
          ],
        },
        mappings: {
          variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "pending",
              targetOrderId: id,
              expectedStatus: "pending",
            },
          ],
        },
        targets: [financialTarget],
      }),
    );
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), manifest], {
        encoding: "utf8",
      }),
    ) as unknown;
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const invokeTax = (input: object, token: string) =>
  op("tancommerceImportHistoricalTaxOrders", { token, method: "POST", input });

it("imports reconciled historical tax allocations and verifies native financial evidence", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-historical-tax-"));
  try {
    const manifest = join(directory, "manifest.json");
    const source = {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "pending",
          customer_id: 7,
          currency: "USD",
          total: "26.40",
          discount_total: "0",
          discount_tax: "0",
          shipping_total: "0",
          shipping_tax: "0",
          total_tax: "2.40",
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
          billing: { email: "account@example.test" },
          shipping: {},
          tax_lines: [{ rate_id: 4, tax_total: "2.40", shipping_tax_total: "0", compound: false }],
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "24.00",
              total: "24.00",
              tax_class: "",
              subtotal_tax: "2.40",
              total_tax: "2.40",
              taxes: [{ id: 4, subtotal: "2.40", total: "2.40" }],
            },
          ],
        },
      ],
    };
    const mappings = {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
      customers: [{ sourceId: 7, targetId: "customer-7" }],
      orders: [] as Array<{
        sourceOrderId: number;
        sourceStatus: string;
        targetOrderId: string;
        expectedStatus: string;
      }>,
    };
    writeFileSync(
      manifest,
      JSON.stringify({
        sourceKey: "woo-test",
        source,
        mappings,
        accountOwners: [
          { sourceCustomerId: 7, targetCustomerId: "customer-7", shopperOwner: "shopper:first" },
        ],
        taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
        taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
      }),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(
        JSON.parse(
          execFileSync(
            process.execPath,
            [scriptPath("migration-historical-tax-orders.mjs"), manifest],
            { encoding: "utf8" },
          ),
        ),
      );
    expect((await invokeTax(plan.request, viewer)).status).toBe(403);
    const imported = await invokeTax({ ...plan.request, apply: true }, staff);
    expect(imported.status, await imported.clone().text()).toBe(200);
    const id = resultSchema.parse(await imported.json()).result.mappings[0].orderId;
    const retry = await invokeTax({ ...plan.request, apply: true }, staff);
    expect(retry.status, await retry.clone().text()).toBe(200);
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    mappings.orders.push({
      sourceOrderId: 10,
      sourceStatus: "pending",
      targetOrderId: id,
      expectedStatus: "pending",
    });
    writeFileSync(manifest, JSON.stringify({ source, mappings, targets: [target] }));
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), manifest], {
        encoding: "utf8",
      }),
    ) as unknown;
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
    const { owner, otherShopper } = await import("./checkout-fixture.ts");
    expect(
      (await op("tancommerceGetMyOrder", { token: owner, input: { orderId: id } })).status,
    ).toBe(200);
    expect(
      (await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId: id } })).status,
    ).toBe(404);
    expect(
      (
        await invokeTax(
          {
            sourceKey: "woo-test",
            apply: true,
            orders: [
              {
                ...fixture().orders[0],
                account: {
                  sourceCustomerId: 7,
                  targetCustomerId: "customer-7",
                  shopperOwner: "shopper:first",
                },
                tax: {
                  lines: [
                    {
                      variantId: "sand",
                      taxClass: "",
                      taxes: [{ rateId: "other-rate", amount: 240 }],
                    },
                  ],
                },
              },
            ],
          },
          staff,
        )
      ).status,
    ).toBe(403);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const invokeDiscount = (input: object, token: string) =>
  op("tancommerceImportHistoricalDiscountOrders", { token, method: "POST", input });

it("imports a verified historical coupon and reconciles its native pricing", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-historical-discount-"));
  try {
    const manifest = join(directory, "manifest.json");
    const source = {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "pending",
          customer_id: 0,
          currency: "USD",
          total: "21.60",
          discount_total: "2.40",
          discount_tax: "0",
          shipping_total: "0",
          shipping_tax: "0",
          total_tax: "0",
          refunds: [],
          fee_lines: [],
          shipping_lines: [],
          coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: "0" }],
          prices_include_tax: false,
          date_created_gmt: "2026-12-01T12:00:00",
          date_paid: null,
          date_paid_gmt: null,
          transaction_id: "",
          payment_method: "",
          payment_method_title: "",
          billing: {},
          shipping: {},
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "24.00",
              total: "21.60",
              subtotal_tax: "0",
              total_tax: "0",
              meta_data: [],
            },
          ],
        },
      ],
    };
    const mappings = {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
      customers: [],
      orders: [] as Array<{
        sourceOrderId: number;
        sourceStatus: string;
        targetOrderId: string;
        expectedStatus: string;
      }>,
    };
    writeFileSync(
      manifest,
      JSON.stringify({
        sourceKey: "woo-test",
        source,
        mappings,
        couponRules: [
          {
            sourceCode: "save10",
            targetCode: "SAVE10",
            discountType: "percent",
            ruleRevision: 3,
            freeShipping: false,
          },
        ],
      }),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(
        JSON.parse(
          execFileSync(
            process.execPath,
            [scriptPath("migration-historical-discount-orders.mjs"), manifest],
            { encoding: "utf8" },
          ),
        ),
      );
    expect((await invokeDiscount(plan.request, viewer)).status).toBe(403);
    const imported = await invokeDiscount({ ...plan.request, apply: true }, staff);
    expect(imported.status, await imported.clone().text()).toBe(200);
    const id = resultSchema.parse(await imported.json()).result.mappings[0].orderId;
    expect((await invokeDiscount({ ...plan.request, apply: true }, staff)).status).toBe(200);
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    mappings.orders.push({
      sourceOrderId: 10,
      sourceStatus: "pending",
      targetOrderId: id,
      expectedStatus: "pending",
    });
    writeFileSync(manifest, JSON.stringify({ source, mappings, targets: [target] }));
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), manifest], {
        encoding: "utf8",
      }),
    ) as unknown;
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
    const order = (await getStorage()).getDocument("order", id);
    expect((await order)?.doc).toMatchObject({
      amount: 2160,
      paymentStatus: "unpaid",
      pricingSnapshot: {
        subtotal: 2400,
        payableAmount: 2160,
        adjustments: { discount: 240 },
        coupon: { code: "SAVE10", ruleRevision: 3, discount: 240, freeShipping: false },
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const invokeDiscountTax = (input: object, token: string) =>
  op("tancommerceImportHistoricalDiscountTaxOrders", { token, method: "POST", input });

it("reconciles combined historical coupon and tax on discounted line amounts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-historical-discount-tax-"));
  try {
    const manifest = join(directory, "manifest.json");
    const source = {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "pending",
          customer_id: 0,
          currency: "USD",
          total: "23.76",
          discount_total: "2.40",
          discount_tax: "0.24",
          shipping_total: "0",
          shipping_tax: "0",
          total_tax: "2.16",
          refunds: [],
          fee_lines: [],
          shipping_lines: [],
          coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: "0.24" }],
          tax_lines: [{ rate_id: 4, tax_total: "2.16", shipping_tax_total: "0", compound: false }],
          prices_include_tax: false,
          date_created_gmt: "2026-12-01T12:00:00",
          date_paid: null,
          date_paid_gmt: null,
          transaction_id: "",
          payment_method: "",
          payment_method_title: "",
          billing: {},
          shipping: {},
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "24.00",
              total: "21.60",
              tax_class: "",
              subtotal_tax: "2.40",
              total_tax: "2.16",
              taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
              meta_data: [],
            },
          ],
        },
      ],
    };
    const mappings = {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
      customers: [],
      orders: [] as Array<{
        sourceOrderId: number;
        sourceStatus: string;
        targetOrderId: string;
        expectedStatus: string;
      }>,
    };
    writeFileSync(
      manifest,
      JSON.stringify({
        sourceKey: "woo-test",
        source,
        mappings,
        couponRules: [
          {
            sourceCode: "save10",
            targetCode: "SAVE10",
            discountType: "percent",
            ruleRevision: 3,
            freeShipping: false,
          },
        ],
        taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
        taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
      }),
    );
    const plan = z
      .object({
        request: z.object({
          sourceKey: z.string(),
          orders: z.array(z.unknown()),
          apply: z.boolean(),
        }),
      })
      .parse(
        JSON.parse(
          execFileSync(
            process.execPath,
            [scriptPath("migration-historical-discount-tax-orders.mjs"), manifest],
            { encoding: "utf8" },
          ),
        ),
      );
    expect((await invokeDiscountTax(plan.request, viewer)).status).toBe(403);
    const imported = await invokeDiscountTax({ ...plan.request, apply: true }, staff);
    expect(imported.status, await imported.clone().text()).toBe(200);
    const id = resultSchema.parse(await imported.json()).result.mappings[0].orderId;
    expect((await invokeDiscountTax({ ...plan.request, apply: true }, staff)).status).toBe(200);
    const invalid = {
      sourceId: 11,
      placedAt: "2026-12-01T12:00:00.000Z",
      currency: "USD",
      account: null,
      items: [{ variantId: "sand", quantity: 2, unitAmount: 1200 }],
      discount: {
        code: "SAVE10",
        discountType: "percent",
        ruleRevision: 3,
        lineDiscounts: [{ variantId: "sand", amount: 2401 }],
      },
      tax: {
        lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 216 }] }],
      },
    };
    expect(
      (await invokeDiscountTax({ sourceKey: "woo-test", orders: [invalid], apply: true }, staff))
        .status,
    ).toBe(409);

    const saved = await (await getStorage()).getDocument("order", id);
    expect(saved?.doc).toMatchObject({
      amount: 2376,
      pricingSnapshot: {
        subtotal: 2400,
        payableAmount: 2376,
        adjustments: {
          discount: 240,
          tax: 216,
          taxBreakdown: {
            lines: [{ variantId: "sand", netAmount: 2160, taxAmount: 216, grossAmount: 2376 }],
          },
        },
      },
    });
    const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
      token: staff,
      input: { orderId: id },
    });
    expect(evidence.status, await evidence.clone().text()).toBe(200);
    const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
    mappings.orders.push({
      sourceOrderId: 10,
      sourceStatus: "pending",
      targetOrderId: id,
      expectedStatus: "pending",
    });
    writeFileSync(manifest, JSON.stringify({ source, mappings, targets: [target] }));
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), manifest], {
        encoding: "utf8",
      }),
    ) as unknown;
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function invokeFees(body: object, token = staff) {
  return op("tancommerceImportHistoricalFeeOrders", { token, method: "POST", input: body });
}

it("imports only authorized untaxed historical fees without changing stock", async () => {
  const input = {
    sourceKey: "woo-test",
    orders: [
      {
        ...fixture().orders[0],
        account: null,
        fees: [{ id: "42", name: "Handling", amount: 300 }],
      },
    ],
  };
  expect((await invokeFees(input, viewer)).status).toBe(403);
  expect(
    (
      await invokeFees({
        ...input,
        orders: [{ ...input.orders[0], fees: [{ id: "42", name: "Handling", amount: 301 }] }],
      })
    ).status,
  ).toBe(403);
  const preview = await invokeFees(input);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const id = resultSchema.parse(await preview.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  const stock = await storage.getDocument("product_variant", "sand");
  expect(await storage.getDocument("order", id)).toBeNull();
  const applied = await invokeFees({ ...input, apply: true });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 2700,
    paymentStatus: "unpaid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      adjustments: {
        fees: [
          {
            id: "42",
            name: "Handling",
            amount: 300,
            taxAmount: 0,
            grossAmount: 300,
            taxable: false,
            taxClass: null,
            taxes: [],
          },
        ],
      },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect((await storage.getDocument("product_variant", "sand"))?.doc).toEqual(stock?.doc);
  const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
    token: staff,
    input: { orderId: id },
  });
  expect(evidence.status).toBe(200);
  const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-fees-evidence-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(
      path,
      JSON.stringify({
        source: {
          woocommerceVersion: "11.4.1",
          currencyDecimals: { USD: 2 },
          orders: [
            {
              id: 10,
              status: "pending",
              currency: "USD",
              prices_include_tax: false,
              total: "27.00",
              discount_total: "0",
              discount_tax: "0",
              shipping_total: "0",
              shipping_tax: "0",
              total_tax: "0",
              refunds: [],
              shipping_lines: [],
              coupon_lines: [],
              fee_lines: [{ id: 42, name: "Handling", total: "3.00", total_tax: "0" }],
              line_items: [
                {
                  product_id: 2,
                  variation_id: 0,
                  quantity: 2,
                  subtotal: "24.00",
                  total: "24.00",
                  subtotal_tax: "0",
                  total_tax: "0",
                },
              ],
            },
          ],
        },
        mappings: {
          variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "pending",
              targetOrderId: id,
              expectedStatus: "pending",
            },
          ],
        },
        targets: [target],
      }),
    );
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), path], {
        encoding: "utf8",
      }),
    );
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  expect(
    resultSchema.parse(await (await invokeFees({ ...input, apply: true })).json()).result,
  ).toMatchObject({ created: 0, unchanged: 1 });
});

const invokeAdjustedTaxedFees = (value: object, token = staff) =>
  op("tancommerceImportHistoricalAdjustedTaxedFeeOrders", {
    token,
    method: "POST",
    input: { sourceKey: "woo-test", orders: [value], apply: true },
  });

it("requires a combined grant for historical shipping and fees", async () => {
  const shipping = { methodId: "flat_rate", methodTitle: "Standard", instanceId: "3", amount: 500 };
  const input = {
    sourceKey: "woo-test",
    orders: [
      {
        ...fixture().orders[0],
        account: null,
        fees: [{ id: "42", name: "Handling", amount: 300 }],
        shipping,
      },
    ],
    apply: true,
  };
  expect((await invokeFees(input, viewer)).status).toBe(403);
  expect(
    (
      await invokeFees({
        ...input,
        orders: [{ ...input.orders[0], shipping: { ...shipping, amount: 501 } }],
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await invokeFees({
        ...input,
        orders: [{ ...input.orders[0], fees: [{ id: "42", name: "Handling", amount: 301 }] }],
      })
    ).status,
  ).toBe(403);
  const response = await invokeFees(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = resultSchema.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 3200,
    historicalShipping: shipping,
    paymentStatus: "unpaid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      payableAmount: 3200,
      adjustments: { shipping: 500, fees: [{ id: "42", amount: 300, taxAmount: 0 }] },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  const evidence = await op("tancommerceGetAdminOrderMigrationEvidence", {
    token: staff,
    input: { orderId: id },
  });
  expect(evidence.status).toBe(200);
  const target = z.object({ result: z.unknown() }).parse(await evidence.json()).result;
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-shipping-fees-evidence-"));
  try {
    const path = join(directory, "manifest.json");
    writeFileSync(
      path,
      JSON.stringify({
        source: {
          woocommerceVersion: "11.4.1",
          currencyDecimals: { USD: 2 },
          orders: [
            {
              id: 10,
              status: "pending",
              currency: "USD",
              prices_include_tax: false,
              total: "32.00",
              discount_total: "0",
              discount_tax: "0",
              shipping_total: "5.00",
              shipping_tax: "0",
              total_tax: "0",
              refunds: [],
              shipping_lines: [{ total: "5.00", total_tax: "0" }],
              coupon_lines: [],
              fee_lines: [{ id: 42, name: "Handling", total: "3.00", total_tax: "0" }],
              line_items: [
                {
                  product_id: 2,
                  variation_id: 0,
                  quantity: 2,
                  subtotal: "24.00",
                  total: "24.00",
                  subtotal_tax: "0",
                  total_tax: "0",
                },
              ],
            },
          ],
        },
        mappings: {
          variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
          orders: [
            {
              sourceOrderId: 10,
              sourceStatus: "pending",
              targetOrderId: id,
              expectedStatus: "pending",
            },
          ],
        },
        targets: [target],
      }),
    );
    const report = JSON.parse(
      execFileSync(process.execPath, [scriptPath("reconcile-order-financials.mjs"), path], {
        encoding: "utf8",
      }),
    );
    expect(z.object({ matches: z.boolean() }).parse(report).matches).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  expect(resultSchema.parse(await (await invokeFees(input)).json()).result).toMatchObject({
    created: 0,
    unchanged: 1,
  });
});

function invokeTaxedFees(body: object, token = staff) {
  return op("tancommerceImportHistoricalTaxedFeeOrders", { token, method: "POST", input: body });
}

it("imports verified exclusive fee taxes and preserves their rate allocations", async () => {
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
  const input = {
    sourceKey: "woo-test",
    orders: [{ ...fixture().orders[0], account: null, taxedFees }],
    apply: true,
  };
  expect((await invokeTaxedFees(input, viewer)).status).toBe(403);
  expect(
    (
      await invokeTaxedFees({
        ...input,
        orders: [
          {
            ...input.orders[0],
            taxedFees: {
              ...taxedFees,
              fees: [{ ...taxedFees.fees[0], taxes: [{ rateId: "rate-1", amount: 31 }] }],
            },
          },
        ],
      })
    ).status,
  ).toBe(403);
  const response = await invokeTaxedFees(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = resultSchema.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 2730,
    paymentStatus: "unpaid",
    fulfillmentStatus: "exception",
    pricingSnapshot: {
      payableAmount: 2730,
      adjustments: {
        tax: 30,
        fees: [
          {
            id: "42",
            taxable: true,
            taxClass: "fee",
            taxAmount: 30,
            grossAmount: 330,
            taxes: [{ rateId: "rate-1", amount: 30 }],
          },
        ],
        taxBreakdown: { taxAmount: 30, lines: [{ variantId: "sand", taxClass: "", taxAmount: 0 }] },
      },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect(resultSchema.parse(await (await invokeTaxedFees(input)).json()).result).toMatchObject({
    created: 0,
    unchanged: 1,
  });
});

it("requires a combined grant for historical fee, coupon, product and shipping tax", async () => {
  const order = {
    ...fixture().orders[0],
    account: null,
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
  };
  expect((await invokeAdjustedTaxedFees(order, viewer)).status).toBe(403);
  expect(
    (await invokeAdjustedTaxedFees({ ...order, shipping: { ...order.shipping, amount: 501 } }))
      .status,
  ).toBe(403);
  const response = await invokeAdjustedTaxedFees(order);
  expect(response.status, await response.clone().text()).toBe(200);
  const id = resultSchema.parse(await response.json()).result.mappings[0].orderId;
  const storage = await getStorage();
  expect((await storage.getDocument("order", id))?.doc).toMatchObject({
    amount: 3259,
    paymentStatus: "unpaid",
    pricingSnapshot: {
      payableAmount: 3259,
      adjustments: {
        tax: 299,
        shipping: 500,
        discount: 240,
        fees: [{ taxAmount: 33 }],
        taxBreakdown: {
          taxAmount: 299,
          lines: [{ taxAmount: 216, netAmount: 2160 }],
          shipping: { taxAmount: 50, netAmount: 500 },
        },
      },
    },
  });
  expect(await storage.getDocument("checkout_attempt", id)).toBeNull();
  expect(
    resultSchema.parse(await (await invokeAdjustedTaxedFees(order)).json()).result,
  ).toMatchObject({
    created: 0,
    unchanged: 1,
  });
});

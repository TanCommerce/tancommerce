import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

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
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

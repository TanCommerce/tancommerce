import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import Stripe from "stripe";
import { z } from "zod";
import {
  calculateCheckoutTax,
  createTancommerceDefinition,
  handleStripeCheckoutWebhook,
  tancommerce,
} from "../src/index.ts";
import {
  readOrderRefundComponentOptions,
  resolveOrderRefundComponents,
} from "../src/order-refund-components.ts";
import { browseCatalog, readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { readAuthorizedStoreOrder } from "../src/order-administration.ts";
import {
  describeProductBundleOrderLine,
  productBundlesCheckout,
  productBundlesCms,
  productBundlesDefinition,
} from "../../product-bundles/src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const definition = {
  title: "Gift settings",
  productId: "gift",
  currency: "USD",
  baseAmount: 0,
  minItems: 2,
  maxItems: 2,
  components: [
    {
      key: "cup",
      productId: "cup",
      variantIds: ["cup-v"],
      min: 1,
      max: 1,
      defaultQuantity: 1,
      pricedIndividually: true,
      discountBps: 1000,
    },
    {
      key: "plate",
      productId: "plate",
      variantIds: ["plate-v"],
      min: 1,
      max: 1,
      defaultQuantity: 1,
      pricedIndividually: true,
    },
  ],
};
const selection = [
  { key: "cup", variantId: "cup-v", quantity: 1 },
  { key: "plate", variantId: "plate-v", quantity: 1 },
];

async function setup(taxedShipping = false) {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-bundle-checkout-"));
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productBundlesDefinition] }),
    {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      auth: {
        getUser: ({ request }) =>
          request.headers.get("authorization") === "Bearer fixture-staff"
            ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
            : null,
      },
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition: commerce,
          resolveCartOwner: () => "shopper",
          resolveShopperKind: () => "account",
          cartBundles: productBundlesCheckout(),
          ...(taxedShipping
            ? {
                orderRefunds: {
                  authorize: ({ session, action }) =>
                    session.user?.id === "staff" && action === "request_stripe",
                },
                stripeCheckout: {
                  successUrl: "https://shop.example/success",
                  cancelUrl: "https://shop.example/cancel",
                  resolveAdjustments: async ({ items, coupon }) => {
                    const taxBreakdown = calculateCheckoutTax({
                      items: items.map(({ variantId, lineSubtotal, taxStatus, taxClass }) => ({
                        variantId,
                        lineSubtotal,
                        taxStatus,
                        taxClass,
                      })),
                      ...(coupon ? { coupon } : null),
                      taxClassSlugs: [],
                      rates: [{ id: "us", country: "US", priority: 1, rateBps: 1000 }],
                      destination: { country: "US" },
                      priceBasis: "exclusive",
                      shipping: { amount: 300, taxClass: { mode: "class", slug: "" } },
                    });
                    return {
                      shipping: 300,
                      discount: coupon?.discount ?? 0,
                      tax: taxBreakdown.taxAmount,
                      taxBreakdown,
                    };
                  },
                },
              }
            : null),
        }),
        productBundlesCms(),
      ],
    },
  );
  for (const [product, type] of [
    ["gift", "bundle"],
    ["cup", "simple"],
    ["plate", "simple"],
  ]) {
    await commitDocument("product", product, {
      title: product,
      productType: type,
      published: true,
    });
  }
  for (const [product, priceCents] of [
    ["gift", 0],
    ["cup", 1000],
    ["plate", 500],
  ] as const) {
    await commitDocument("product_variant", product + "-v", {
      product,
      sku: product,
      currency: "USD",
      priceCents,
      inventory: 10,
      published: true,
    });
  }
  await commitDocument("product_bundle", "gift-config", definition);
}

async function op(name: string, input: object, method: "GET" | "POST", staff = false) {
  const url = new URL("https://shop.example/api/cms/v1/ops/" + name);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(
      url,
      method === "GET"
        ? {}
        : {
            method,
            headers: {
              origin: url.origin,
              "content-type": "application/json",
              ...(staff ? { authorization: "Bearer fixture-staff" } : null),
            },
            body: JSON.stringify(input),
          },
    ),
  );
}
const add = () =>
  op("tancommerceAddCartBundle", { productId: "gift", quantity: 2, selection }, "POST");
async function quote() {
  const response = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(response.status).toBe(200);
  return z
    .object({
      result: z.object({
        version: z.string(),
        subtotal: z.int(),
        payableAmount: z.int(),
        items: z.array(
          z.object({ variantId: z.string(), quantity: z.int(), lineSubtotal: z.int() }),
        ),
      }),
    })
    .parse(await response.json()).result;
}
const confirm = (quoteVersion: string) =>
  op("tancommerceConfirmCheckout", { quoteVersion, requestId: randomUUID() }, "POST");

it("adds, reprices, reserves and removes a complete bundle without trusting client amounts", async () => {
  await setup();
  expect((await add()).status).toBe(200);
  expect((await add()).status).toBe(409);
  const initial = await quote();
  expect(initial).toMatchObject({
    subtotal: 2800,
    payableAmount: 2800,
    items: [
      { variantId: "gift-v", quantity: 2, lineSubtotal: 0 },
      { variantId: "cup-v", quantity: 2, lineSubtotal: 1800 },
      { variantId: "plate-v", quantity: 2, lineSubtotal: 1000 },
    ],
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "cup-v", quantity: 0 }, "POST")).status,
  ).toBe(409);
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    components: [{ ...definition.components[0], discountBps: 2000 }, definition.components[1]],
  });
  expect((await confirm(initial.version)).status).toBe(409);
  const fresh = await quote();
  expect(fresh.subtotal).toBe(2600);
  const response = await confirm(fresh.version);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { status: "reserved" } });
  expect((await op("tancommerceRemoveCartBundle", { variantId: "cup-v" }, "POST")).status).toBe(
    200,
  );
});

it("rejects incomplete and forged bundle selections", async () => {
  await setup();
  expect(
    (
      await op(
        "tancommerceAddCartBundle",
        { productId: "gift", quantity: 1, selection: selection.slice(1) },
        "POST",
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await op(
        "tancommerceAddCartBundle",
        {
          productId: "gift",
          quantity: 1,
          selection: [{ ...selection[0], price: 1 }, selection[1]],
        },
        "POST",
      )
    ).status,
  ).toBe(409);
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    components: [
      { ...definition.components[0], visible: false, pricedIndividually: false, discountBps: 0 },
      definition.components[1],
    ],
  });
  expect((await add()).status).toBe(409);
  const cart = await op("tancommerceGetCart", {}, "GET");
  expect(await cart.json()).toMatchObject({ result: { items: [] } });
});

it("completes a zero-total bundle and preserves component configuration in the order", async () => {
  await setup();
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    components: definition.components.map((component) => ({
      ...component,
      discountBps: 10_000,
    })),
  });
  expect((await add()).status).toBe(200);
  const current = await quote();
  expect(current.payableAmount).toBe(0);
  const response = await confirm(current.version);
  expect(response.status).toBe(200);
  const result = z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await response.json()).result;
  const ctx = systemContext("Verify bundle order");
  const order = await getAs(ctx, { collection: "order", id: result.id });
  expect(order?.doc.items).toMatchObject([
    {
      variantId: "gift-v",
      quantity: 2,
      configuration: { "product-bundles": { productId: "gift", key: "$parent" } },
    },
    {
      variantId: "cup-v",
      quantity: 2,
      configuration: { "product-bundles": { productId: "gift", key: "cup" } },
    },
    {
      variantId: "plate-v",
      quantity: 2,
      configuration: { "product-bundles": { productId: "gift", key: "plate" } },
    },
  ]);
  const describe = describeProductBundleOrderLine;
  const detail = await readAuthorizedStoreOrder({
    orderId: result.id,
    authorize: () => true,
    describeOrderLine: describe,
  });
  expect(detail.items.map((item) => item.descriptions)).toEqual([
    [{ label: "Product bundle", value: "gift × 2" }],
    [{ label: "Bundle component", value: "cup · 1 per bundle" }],
    [{ label: "Bundle component", value: "plate · 1 per bundle" }],
  ]);
  expect(detail.items[0]).not.toHaveProperty("configuration");
  let projected = false;
  await expect(
    readAuthorizedStoreOrder({
      orderId: result.id,
      authorize: () => false,
      describeOrderLine: () => {
        projected = true;
        return [];
      },
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(projected).toBe(false);
  expect((await getAs(ctx, { collection: "product_variant", id: "cup-v" }))?.doc.inventory).toBe(8);
  expect((await getAs(ctx, { collection: "product_variant", id: "plate-v" }))?.doc.inventory).toBe(
    8,
  );
}, 30_000);

it("preserves a fixed parent price separately from individually priced children", async () => {
  await setup();
  await commitDocument("product_bundle", "gift-config", { ...definition, baseAmount: 100 });
  expect((await add()).status).toBe(200);
  const result = await quote();
  expect(result).toMatchObject({
    subtotal: 3000,
    payableAmount: 3000,
    items: [
      { variantId: "gift-v", quantity: 2, lineSubtotal: 200 },
      { variantId: "cup-v", quantity: 2, lineSubtotal: 1800 },
      { variantId: "plate-v", quantity: 2, lineSubtotal: 1000 },
    ],
  });
  expect((await confirm(result.version)).status).toBe(200);
});

it("reserves hidden fixed components without exposing them to shoppers", async () => {
  await setup();
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    baseAmount: 0,
    components: [
      { ...definition.components[0], visible: false, pricedIndividually: false, discountBps: 0 },
      { ...definition.components[1], discountBps: 10_000 },
    ],
  });
  const response = await op(
    "tancommerceAddCartBundle",
    { productId: "gift", quantity: 2, selection: [selection[1]] },
    "POST",
  );
  expect(response.status).toBe(200);
  expect(JSON.stringify(await response.json())).not.toContain("cup-v");
  const cart = await op("tancommerceGetCart", {}, "GET");
  expect(JSON.stringify(await cart.json())).not.toContain("cup-v");
  const current = await quote();
  expect(current.items.map(({ variantId }) => variantId)).toEqual(["gift-v", "plate-v"]);
  const confirmed = await confirm(current.version);
  expect(confirmed.status).toBe(200);
  const result = z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await confirmed.json()).result;
  const ctx = systemContext("Verify hidden bundle stock and order");
  const order = await getAs(ctx, { collection: "order", id: result.id });
  expect(order?.doc.items).toMatchObject([
    { variantId: "gift-v" },
    { variantId: "cup-v", shopperHidden: true, quantity: 2 },
    { variantId: "plate-v" },
  ]);
  expect((await getAs(ctx, { collection: "product_variant", id: "cup-v" }))?.doc.inventory).toBe(8);
  const detail = await op("tancommerceGetMyOrder", { orderId: result.id }, "GET");
  expect(detail.status).toBe(200);
  expect(JSON.stringify(await detail.json())).not.toContain("cup-v");
}, 30_000);

it("exposes bundle catalog entries only to hosts that opt in", async () => {
  await setup();
  expect(await readCatalogProduct("gift")).toBeNull();
  expect((await readCatalog()).some(({ id }) => id === "gift")).toBe(false);
  expect(await readCatalogProduct("gift", { includeBundles: true })).toMatchObject({
    id: "gift",
    productType: "bundle",
  });
  expect((await browseCatalog({ page: 1, includeBundles: true })).items).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: "gift", productType: "bundle" })]),
  );
  expect(
    (await op("tancommerceSetCartItem", { variantId: "gift-v", quantity: 1 }, "POST")).status,
  ).toBe(404);
}, 30_000);

it("combines repeated variants without losing component prices or stock", async () => {
  await setup();
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    minItems: 3,
    maxItems: 3,
    components: [
      {
        ...definition.components[0],
        key: "cup",
        pricedIndividually: true,
        discountBps: 10_000,
      },
      { ...definition.components[0], key: "extra" },
      { ...definition.components[0], key: "third", discountBps: 5000 },
    ],
  });
  const response = await op(
    "tancommerceAddCartBundle",
    {
      productId: "gift",
      quantity: 2,
      selection: [
        selection[0],
        { key: "extra", variantId: "cup-v", quantity: 1 },
        { key: "third", variantId: "cup-v", quantity: 1 },
      ],
    },
    "POST",
  );
  expect(response.status).toBe(200);
  await response.json();
  const current = await quote();
  expect(current.subtotal).toBe(2800);
  expect(current.items).toMatchObject([
    { variantId: "gift-v", quantity: 2, lineSubtotal: 0 },
    { variantId: "cup-v", quantity: 6, lineSubtotal: 2800 },
  ]);
  const confirmationResponse = await confirm(current.version);
  expect(confirmationResponse.status).toBe(200);
  const result = z
    .object({ result: z.object({ id: z.string(), status: z.literal("reserved") }) })
    .parse(await confirmationResponse.json()).result;
  const ctx = systemContext("Verify aggregated bundle inventory");
  const attempt = await getAs(ctx, { collection: "checkout_attempt", id: result.id });
  expect(attempt?.doc.stockReservations).toEqual(
    expect.arrayContaining([expect.objectContaining({ variantId: "cup-v", reservedQuantity: 6 })]),
  );
}, 30_000);

const resize = (quantity: number) =>
  op("tancommerceSetCartBundleQuantity", { variantId: "cup-v", quantity }, "POST");

it("resizes the complete bundle atomically and preserves the cart on failure", async () => {
  await setup();
  expect((await add()).status).toBe(200);
  const initial = await quote();
  expect((await resize(3)).status).toBe(200);
  const updated = await quote();
  expect(updated.subtotal).toBe(4200);
  expect(updated.items.map(({ quantity }) => quantity)).toEqual([3, 3, 3]);
  expect((await confirm(initial.version)).status).toBe(409);
  expect((await resize(1000)).status).toBe(409);
  expect(await quote()).toMatchObject(updated);
}, 30_000);

it("rejects a variant shared by hidden and visible bundle components", async () => {
  await setup();
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    components: [
      ...definition.components,
      {
        ...definition.components[0],
        key: "secret",
        visible: false,
        pricedIndividually: false,
        discountBps: 0,
      },
    ],
    minItems: 3,
    maxItems: 3,
  });
  expect((await add()).status).toBe(409);
  expect(await (await op("tancommerceGetCart", {}, "GET")).json()).toMatchObject({
    result: { items: [] },
  });
}, 30_000);

it("allocates partial refunds from the bundle checkout tax and shipping snapshot", async () => {
  await setup(true);
  expect((await add()).status).toBe(200);
  const current = await quote();
  expect(current).toMatchObject({ subtotal: 2800, payableAmount: 3410 });
  const response = await confirm(current.version);
  expect(response.status).toBe(200);
  const result = z
    .object({ result: z.object({ id: z.string(), status: z.literal("reserved") }) })
    .parse(await response.json()).result;
  const ctx = systemContext("Verify bundle refund allocation");
  const attempt = await getAs(ctx, { collection: "checkout_attempt", id: result.id });
  const saved = z
    .object({
      quote: z
        .object({
          items: z.array(
            z
              .object({ variantId: z.string(), quantity: z.int(), unitAmount: z.int() })
              .passthrough(),
          ),
        })
        .passthrough(),
    })
    .parse(attempt?.doc);
  const input = {
    quote: saved.quote,
    orderItems: saved.quote.items,
    orderAmount: 3410,
    currency: "USD",
    entries: [],
  };
  expect(readOrderRefundComponentOptions(input)).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ variantId: "cup-v", amount: 1980, taxAmount: 180 }),
      expect.objectContaining({ variantId: "plate-v", amount: 1100, taxAmount: 100 }),
    ]),
    shipping: expect.objectContaining({ amount: 330, taxAmount: 30 }),
  });
  expect(
    resolveOrderRefundComponents({
      ...input,
      selection: { items: [{ variantId: "cup-v", quantity: 1 }], shipping: false, fees: [] },
      amount: 990,
    }),
  ).toMatchObject({
    items: [{ variantId: "cup-v", quantity: 1, amount: 990, taxAmount: 90 }],
  });
}, 30_000);

it("settles a paid bundle once and restores only the refunded component stock", async () => {
  await setup(true);
  expect((await add()).status).toBe(200);
  const current = await quote();
  const confirmed = await confirm(current.version);
  expect(confirmed.status).toBe(200);
  const checkoutId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json()).result.id;

  const secret = "whsec_bundle_fixture";
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_bundlefixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  let session:
    | {
        id: string;
        object: string;
        mode: string;
        status: string;
        livemode: boolean;
        expires_at: number;
        amount_total: number;
        currency: string;
        metadata: { checkoutAttemptId: string | null };
        client_reference_id: string | null;
        customer: null;
        url: string;
      }
    | undefined;
  let paid = false;
  let refundStatus = "succeeded";
  const refundRequests: Array<{
    charge: string | null;
    amount: string | null;
    key: string | null;
    idempotency: string | null;
  }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (
      url.origin !== "https://api.stripe.com" ||
      request.headers.get("authorization") !== "Bearer sk_test_bundlefixture"
    ) {
      throw new Error("Unexpected external request.");
    }
    if (url.pathname === "/v1/account") {
      return Response.json({ id: "acct_bundle", object: "account" });
    }
    if (url.pathname === "/v1/checkout/sessions" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      session = {
        id: "cs_test_bundle",
        object: "checkout.session",
        mode: "payment",
        status: "open",
        livemode: false,
        expires_at: Number(form.get("expires_at")),
        amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
        currency: form.get("line_items[0][price_data][currency]") ?? "usd",
        metadata: { checkoutAttemptId: form.get("metadata[checkoutAttemptId]") },
        client_reference_id: form.get("client_reference_id"),
        customer: null,
        url: "https://checkout.stripe.com/c/pay/cs_test_bundle",
      };
      return Response.json(session);
    }
    if (url.pathname === "/v1/checkout/sessions/cs_test_bundle" && session) {
      return Response.json({
        ...session,
        status: paid ? "complete" : "open",
        payment_status: paid ? "paid" : "unpaid",
        payment_intent: paid ? "pi_bundle" : null,
        customer_details: { email: "buyer@example.test" },
      });
    }
    if (url.pathname === "/v1/payment_intents/pi_bundle" && session && paid) {
      return Response.json({
        id: "pi_bundle",
        object: "payment_intent",
        status: "succeeded",
        livemode: false,
        amount_received: session.amount_total,
        currency: session.currency,
        latest_charge: "ch_bundle",
      });
    }
    if (url.pathname === "/v1/charges/ch_bundle" && session && paid) {
      return Response.json({
        id: "ch_bundle",
        object: "charge",
        livemode: false,
        paid: true,
        captured: true,
        amount_captured: session.amount_total,
        amount_refunded: 0,
        currency: session.currency,
        payment_intent: "pi_bundle",
        transfer_data: null,
      });
    }
    if (url.pathname === "/v1/refunds" && request.method === "POST" && session) {
      const form = new URLSearchParams(await request.text());
      const key = form.get("metadata[tancommerceRefundRequest]");
      refundRequests.push({
        charge: form.get("charge"),
        amount: form.get("amount"),
        key,
        idempotency: request.headers.get("idempotency-key"),
      });
      return Response.json({
        id: "re_bundle",
        object: "refund",
        charge: "ch_bundle",
        payment_intent: "pi_bundle",
        amount: Number(form.get("amount")),
        currency: session.currency,
        metadata: { tancommerceRefundRequest: key },
        created: 1_800_000_000,
        status: refundStatus,
      });
    }
    throw new Error("Unexpected Stripe fixture request: " + url.pathname);
  });
  const started = await op("tancommerceStartCheckout", { checkoutId }, "POST");
  expect(started.status).toBe(200);
  if (!session) {
    throw new Error("Stripe session was not created.");
  }
  paid = true;
  const payload = JSON.stringify({
    id: "evt_bundle",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        ...session,
        status: "complete",
        payment_status: "paid",
        payment_intent: "pi_bundle",
      },
    },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  const deliver = () =>
    handleStripeCheckoutWebhook(
      new Request("https://shop.example/api/stripe/webhook", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": signature },
      }),
    );
  expect((await deliver()).status).toBe(204);
  expect((await deliver()).status).toBe(204);

  const ctx = systemContext("Verify paid bundle and refund stock");
  const order = await getAs(ctx, { collection: "order", id: checkoutId });
  const attempt = await getAs(ctx, { collection: "checkout_attempt", id: checkoutId });
  expect(order?.doc).toMatchObject({ amount: 3410, paymentStatus: "paid" });
  expect(attempt?.doc.paymentStatus).toBe("paid");
  expect((await getAs(ctx, { collection: "product_variant", id: "cup-v" }))?.doc.inventory).toBe(8);
  if (!order || !attempt) {
    throw new Error("Paid order unavailable.");
  }
  const request = {
    orderId: checkoutId,
    requestId: randomUUID(),
    amount: 1980,
    components: { items: [{ variantId: "cup-v" }], shipping: false, fees: [] },
    restock: true,
  };
  expect((await op("tancommerceRequestStripeOrderRefund", request, "POST")).status).toBe(403);
  const refund = () => op("tancommerceRequestStripeOrderRefund", request, "POST", true);
  const recorded = await refund();
  expect(recorded.status).toBe(200);
  expect(await recorded.json()).toMatchObject({
    result: { status: "recorded", restockStatus: "completed", refundedAmount: 1980 },
  });
  const duplicate = await refund();
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toMatchObject({
    result: { status: "recorded", duplicate: true, restockStatus: "completed" },
  });
  expect(refundRequests).toHaveLength(1);
  expect(refundRequests[0]).toMatchObject({
    charge: "ch_bundle",
    amount: "1980",
    key: expect.stringMatching(/^refund-[a-f0-9]{64}$/),
    idempotency: refundRequests[0]?.key,
  });
  const reused = await op(
    "tancommerceRequestStripeOrderRefund",
    { ...request, amount: 1000 },
    "POST",
    true,
  );
  expect(reused.status).toBe(409);
  expect((await getAs(ctx, { collection: "product_variant", id: "cup-v" }))?.doc.inventory).toBe(
    10,
  );
  expect((await getAs(ctx, { collection: "product_variant", id: "plate-v" }))?.doc.inventory).toBe(
    8,
  );
  const overRefund = await op(
    "tancommerceRequestStripeOrderRefund",
    { ...request, requestId: randomUUID() },
    "POST",
    true,
  );
  expect(overRefund.status).toBe(409);
  expect(refundRequests).toHaveLength(1);
  refundStatus = "failed";
  const failed = await op(
    "tancommerceRequestStripeOrderRefund",
    {
      orderId: checkoutId,
      requestId: randomUUID(),
      amount: 1100,
      components: { items: [{ variantId: "plate-v" }], shipping: false, fees: [] },
      restock: true,
    },
    "POST",
    true,
  );
  expect(failed.status).toBe(200);
  expect(await failed.json()).toMatchObject({
    result: { status: "failed", refundedAmount: 1980 },
  });
  expect((await getAs(ctx, { collection: "product_variant", id: "plate-v" }))?.doc.inventory).toBe(
    8,
  );
  expect(refundRequests).toHaveLength(2);
  expect(refundRequests[0]).toMatchObject({
    charge: "ch_bundle",
    amount: "1980",
    key: expect.stringMatching(/^refund-[a-f0-9]{64}$/),
    idempotency: refundRequests[0]?.key,
  });
}, 30_000);

it("validates and preserves wildcard selections through bundle checkout", async () => {
  await setup();
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  for (const id of ["blue", "red"]) {
    await commitDocument("product_attribute_term", id, {
      name: id,
      attribute: "color",
      published: true,
    });
  }
  await commitDocument("product", "cup", {
    title: "Cup",
    productType: "variable",
    attributeTerms: ["blue", "red"],
    published: true,
  });
  await commitDocument("product_variant", "cup-v", {
    product: "cup",
    sku: "cup",
    currency: "USD",
    priceCents: 1000,
    inventory: 10,
    published: true,
    variationAttributeTerms: [],
    variationAnyAttributes: ["color"],
  });
  const wildcard = { ...selection[0], attributeTermIds: ["blue"] };
  const submit = (entries: Array<object>) =>
    op("tancommerceAddCartBundle", { productId: "gift", quantity: 2, selection: entries }, "POST");
  expect((await submit(selection)).status).toBe(409);
  expect(
    (await submit([{ ...wildcard, attributeTermIds: ["unassigned"] }, selection[1]])).status,
  ).toBe(409);
  expect((await submit([{ ...wildcard, price: 1 }, selection[1]])).status).toBe(409);
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    minItems: 3,
    maxItems: 3,
    components: [...definition.components, { ...definition.components[0], key: "extra" }],
  });
  expect(
    (
      await submit([
        wildcard,
        selection[1],
        { ...wildcard, key: "extra", attributeTermIds: ["red"] },
      ])
    ).status,
  ).toBe(409);
  expect((await submit([wildcard, selection[1], { ...wildcard, key: "extra" }])).status).toBe(200);
  const cart = await (await op("tancommerceGetCart", {}, "GET")).json();
  expect(cart).toMatchObject({
    result: {
      items: [
        { variantId: "gift-v" },
        { variantId: "cup-v", quantity: 4, attributeTermIds: ["blue"] },
        { variantId: "plate-v" },
      ],
    },
  });
  const initial = await quote();
  expect(
    (await op("tancommerceSetCartBundleQuantity", { variantId: "cup-v", quantity: 3 }, "POST"))
      .status,
  ).toBe(200);
  expect((await confirm(initial.version)).status).toBe(409);
  const fresh = await quote();
  expect((await confirm(fresh.version)).status).toBe(200);
  await commitDocument("product_attribute_term", "blue", {
    name: "blue",
    attribute: "color",
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(409);
}, 30_000);

it("keeps fixed wildcard attributes private and validates them for hidden components", async () => {
  await setup();
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  await commitDocument("product_attribute_term", "blue", {
    name: "Blue",
    attribute: "color",
    published: true,
  });
  await commitDocument("product", "cup", {
    title: "Cup",
    productType: "variable",
    attributeTerms: ["blue"],
    published: true,
  });
  await commitDocument("product_variant", "cup-v", {
    product: "cup",
    sku: "cup",
    currency: "USD",
    priceCents: 1000,
    inventory: 10,
    published: true,
    variationAttributeTerms: [],
    variationAnyAttributes: ["color"],
  });
  const hidden = {
    ...definition.components[0],
    visible: false,
    pricedIndividually: false,
    discountBps: 0,
    fixedAttributeTermIds: ["blue"],
  };
  const config = { ...definition, components: [hidden, definition.components[1]] };
  await commitDocument("product_bundle", "gift-config", config);
  const input = { productId: "gift", quantity: 2, selection: [selection[1]] };
  const publicConfig = await op("tancommerceGetProductBundle", { productId: "gift" }, "GET");
  expect(JSON.stringify(await publicConfig.json())).not.toContain("blue");
  const publicQuote = await op("tancommerceQuoteProductBundle", input, "GET");
  expect(JSON.stringify(await publicQuote.json())).not.toContain("blue");
  expect((await op("tancommerceAddCartBundle", input, "POST")).status).toBe(200);
  const cart = await (await op("tancommerceGetCart", {}, "GET")).json();
  expect(JSON.stringify(cart)).not.toContain("blue");
  expect(JSON.stringify(cart)).not.toContain("cup-v");
  const current = await quote();
  expect((await confirm(current.version)).status).toBe(200);
  await commitDocument("product_attribute_term", "blue", {
    name: "Blue",
    attribute: "color",
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(409);
}, 30_000);

it("projects assembled, partially assembled and unassembled shipping without double counting", async () => {
  await setup();
  for (const [id, type, weight] of [
    ["gift", "bundle", 1],
    ["cup", "simple", 2],
    ["plate", "simple", 3],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      productType: type,
      weight: String(weight),
      published: true,
    });
  }
  await commitDocument("store_settings", "weight-unit", {
    key: "weight_unit",
    valueJson: "kg",
    published: false,
  });
  await commitDocument("shipping_zone", "us", {
    name: "US",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "weight", {
    name: "Weight",
    zone: "us",
    type: "weight",
    weightRate: { currency: "USD", baseMinor: 100, perGramMinor: 0.1 },
    enabled: true,
    published: false,
  });
  expect((await add()).status).toBe(200);
  expect(
    (await op("tancommerceSetCheckoutDestination", { destination: { country: "US" } }, "POST"))
      .status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCheckoutShippingMethod", { shippingMethodId: "weight" }, "POST"))
      .status,
  ).toBe(200);
  const resolveAdjustments = vi.fn(
    async ({ configuredShippingAmount }: { configuredShippingAmount?: number }) => ({
      shipping: configuredShippingAmount ?? 0,
      discount: 0,
      tax: 0,
      shippingMethodId: "weight",
    }),
  );
  const getQuote = () =>
    getCheckoutQuote("tancommerce", "shopper", {
      request: new Request("https://shop.example"),
      itemPricingExtensions: [productBundlesCheckout().pricing],
      resolveAdjustments,
    });
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    shipping: { mode: "assembled", weight: "preserve" },
    components: [
      { ...definition.components[0], shippedIndividually: true },
      definition.components[1],
    ],
  });
  const assembled = await getQuote();
  expect(assembled.adjustments.shipping).toBe(1300);
  expect(resolveAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({
      items: expect.arrayContaining([
        expect.objectContaining({
          variantId: "gift-v",
          requiresShipping: true,
          weight: 4,
          shippingValue: 1000,
        }),
        expect.objectContaining({ variantId: "cup-v", requiresShipping: true, weight: 2 }),
        expect.objectContaining({ variantId: "plate-v", requiresShipping: false }),
      ]),
    }),
  );
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    shipping: { mode: "assembled", weight: "container" },
    components: [
      { ...definition.components[0], shippedIndividually: true },
      definition.components[1],
    ],
  });
  expect((await getQuote()).adjustments.shipping).toBe(700);
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    shipping: { mode: "unassembled" },
  });
  const unassembled = await getQuote();
  expect(unassembled.adjustments.shipping).toBe(1100);
  expect(unassembled.version).not.toBe(assembled.version);
  await commitDocument("product_bundle", "gift-config", {
    ...definition,
    shipping: { mode: "assembled", weight: "preserve" },
  });
  await commitDocument("product", "gift", {
    title: "Gift",
    productType: "bundle",
    virtual: true,
    published: true,
  });
  await expect(getQuote()).rejects.toMatchObject({ code: "CONFLICT" });
}, 30_000);

const edit = (entries: Array<object>) =>
  op("tancommerceEditCartBundle", { variantId: "gift-v", quantity: 1, selection: entries }, "POST");
it("edits an opted-in bundle atomically using current merchant settings", async () => {
  await setup();
  expect((await add()).status).toBe(200);
  const original = await quote();
  expect((await edit(selection)).status).toBe(409);
  expect(await quote()).toMatchObject(original);
  await commitDocument("product_variant", "cup-v2", {
    product: "cup",
    sku: "cup-2",
    currency: "USD",
    priceCents: 500,
    inventory: 10,
    published: true,
  });
  const config = {
    ...definition,
    cartEditing: true,
    components: [
      { ...definition.components[0], variantIds: ["cup-v", "cup-v2"] },
      definition.components[1],
    ],
  };
  await commitDocument("product_bundle", "gift-config", config);
  const changed = [{ ...selection[0], variantId: "cup-v2" }, selection[1]];
  expect((await edit([{ ...changed[0], variantId: "forged" }, changed[1]])).status).toBe(409);
  expect((await edit(changed)).status).toBe(200);
  const updated = await quote();
  expect(updated.items.map((item) => item.variantId)).toEqual(["gift-v", "cup-v2", "plate-v"]);
  expect(updated.subtotal).toBe(950);
  expect((await confirm(original.version)).status).toBe(409);
  await commitDocument("product_bundle", "gift-config", { ...config, cartEditing: false });
  expect((await edit(selection)).status).toBe(409);
  expect(await quote()).toMatchObject({ items: updated.items, subtotal: updated.subtotal });
}, 30_000);

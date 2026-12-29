import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createCartOps } from "../src/cart.ts";
import {
  confirm,
  confirmShopper,
  context,
  getQuoteVersion,
  guest,
  op,
  otherShopper,
  owner,
  setAdjustments,
  setItem,
} from "./checkout-fixture.ts";

async function createOrder(token: string, orderNumber: string, backorderedQuantity?: number) {
  expect((await setItem(token, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(token);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("The confirmed checkout attempt is missing.");
  }
  const quote = z
    .object({
      currency: z.string(),
      payableAmount: z.int(),
      items: z.array(
        z.object({
          productId: z.string(),
          variantId: z.string(),
          quantity: z.int(),
          unitAmount: z.int(),
        }),
      ),
    })
    .parse(attempt.doc.quote);
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber,
      customerEmail: "private-shopper@example.test",
      stripePaymentIntentId: `pi_private_${checkout.id}`,
      providerPaymentKey: `provider_private_${checkout.id}`,
      providerPaymentIdentity: { account: `acct_private_${checkout.id}` },
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items.map((item) => ({
        ...item,
        unitCostAmount: 999,
        ...(backorderedQuantity === undefined ? null : { backorderedQuantity }),
      })),
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, paymentStatus: "paid", reservationState: "consumed" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  return checkout.id;
}

it("registers shopper history only with the checkout-enabled cart surface", () => {
  const disabled = createCartOps("tancommerce", () => null, false).map(({ name }) => name);
  const enabled = createCartOps("tancommerce", () => null, true).map(({ name }) => name);

  expect(disabled).not.toContain("tancommerceListMyOrders");
  expect(disabled).not.toContain("tancommerceGetMyOrder");
  expect(disabled).not.toContain("tancommerceListMyOrderNotes");
  expect(enabled).toContain("tancommerceListMyOrders");
  expect(enabled).toContain("tancommerceGetMyOrder");
  expect(enabled).toContain("tancommerceListMyOrderNotes");
});

function requestCommerceExport(token: string | undefined, input: object = {}) {
  return op("tancommerceExportMyCommerceDataPage", { method: "POST", token, input });
}

it("exports the recorded checkout destinations and street only to the owning account", async () => {
  const orderId = await createOrder(owner, "TC-EXPORT-DESTINATION");
  const attempt = await getAs(context, { collection: "checkout_attempt", id: orderId });
  if (!attempt) {
    throw new Error("The owned checkout is missing.");
  }
  await commitDocument(
    "checkout_attempt",
    orderId,
    {
      ...attempt.doc,
      billingCountry: "GB",
      shippingDestination: { country: "GB", city: "London", postcode: "SW1A 1AA" },
      shippingStreet: { line1: "1 Private Street", line2: "Unit 2" },
    },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const response = await requestCommerceExport(owner);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      orders: [
        {
          orderId,
          billingDestination: { country: "GB" },
          shippingDestination: { country: "GB", city: "London", postcode: "SW1A 1AA" },
          shippingStreet: { line1: "1 Private Street", line2: "Unit 2" },
        },
      ],
    },
  });
  expect(await (await requestCommerceExport(otherShopper)).text()).not.toContain(
    "1 Private Street",
  );
});

it("exports only the signed-in account's supported commerce data in private pages", async () => {
  const first = await createOrder(owner, "TC-EXPORT-1");
  const second = await createOrder(owner, "TC-EXPORT-2");
  const foreign = await createOrder(otherShopper, "TC-FOREIGN-EXPORT");
  const guestOrder = await createOrder(guest, "TC-GUEST-EXPORT");
  const response = await requestCommerceExport(owner, { limit: 1 });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const rawPage: unknown = await response.json();
  const page = z
    .object({
      result: z.object({
        orders: z.array(z.object({ orderId: z.string(), customerEmail: z.string().nullable() })),
        addresses: z.unknown(),
        nextCursor: z.string().nullable(),
        unsupportedOrders: z.int(),
      }),
    })
    .parse(rawPage).result;
  expect(page.orders).toHaveLength(1);
  expect(page.orders[0]?.customerEmail).toBe("private-shopper@example.test");
  expect(page.addresses).toEqual({ status: "not_configured" });
  expect(page.nextCursor).toBeTruthy();
  if (!page.nextCursor) {
    throw new Error("Expected another export page.");
  }
  const nextResponse = await requestCommerceExport(owner, { cursor: page.nextCursor, limit: 1 });
  expect(nextResponse.status).toBe(200);
  const rawNext: unknown = await nextResponse.json();
  const next = z
    .object({
      result: z.object({ orders: z.array(z.object({ orderId: z.string() })), addresses: z.null() }),
    })
    .parse(rawNext).result;
  expect([page.orders[0]?.orderId, next.orders[0]?.orderId].sort()).toEqual([first, second].sort());
  const serialized = JSON.stringify([rawPage, rawNext]);
  expect(serialized).not.toContain(foreign);
  expect(serialized).not.toContain(guestOrder);
  expect(serialized).not.toContain("provider_private");
  expect(serialized).not.toContain("pi_private");
  expect(serialized).not.toContain("unitCostAmount");
  expect((await requestCommerceExport(guest)).status).toBe(401);
  expect((await requestCommerceExport(undefined)).status).toBe(401);
  expect((await requestCommerceExport(owner, { owner: otherShopper })).status).toBe(400);
  expect((await requestCommerceExport(owner, { limit: 26 })).status).toBe(400);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: first });
  if (!attempt) {
    throw new Error("The owned checkout is missing.");
  }
  await commitDocument(
    "checkout_attempt",
    first,
    { ...attempt.doc, shopperKind: "guest" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const legacy = await requestCommerceExport(owner);
  const legacyBody = z
    .object({
      result: z.object({
        orders: z.array(z.object({ orderId: z.string() })),
        unsupportedOrders: z.int(),
      }),
    })
    .parse(await legacy.json()).result;
  expect(legacyBody).toMatchObject({ orders: [{ orderId: second }], unsupportedOrders: 1 });
});

it("lists only the current shopper's orders with stable, private cursor pages", async () => {
  const firstOrderId = await createOrder(owner, "TC-OWNED-1");
  const secondOrderId = await createOrder(owner, "TC-OWNED-2");
  const orderNumbers = new Map([
    [firstOrderId, "TC-OWNED-1"],
    [secondOrderId, "TC-OWNED-2"],
  ]);
  const expectedOrderIds = [firstOrderId, secondOrderId].sort();
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  await confirmShopper(owner);
  const foreignOrderId = await createOrder(otherShopper, "TC-FOREIGN");

  const firstResponse = await op("tancommerceListMyOrders", {
    token: owner,
    input: { limit: 1 },
  });
  expect(firstResponse.status).toBe(200);
  const firstBody: unknown = await firstResponse.json();
  const firstJson = JSON.stringify(firstBody);
  expect(firstJson).not.toContain("FOREIGN");
  expect(firstJson).not.toContain("private-shopper");
  expect(firstJson).not.toContain("pi_private");
  expect(firstJson).not.toContain("provider_private");
  expect(firstJson).not.toContain("acct_private");

  const first = z
    .object({
      result: z
        .object({
          items: z.array(
            z
              .object({
                orderId: z.string(),
                orderNumber: z.string(),
                status: z.enum([
                  "pending",
                  "on-hold",
                  "processing",
                  "paid",
                  "fulfilled",
                  "cancelled",
                  "refunded",
                  "partially_refunded",
                ]),
                paymentStatus: z.enum([
                  "unpaid",
                  "authorized",
                  "paid",
                  "no_payment_required",
                  "failed",
                  "refunded",
                  "partially_refunded",
                ]),
                fulfillmentStatus: z.enum(["ready", "exception"]),
                amount: z.int(),
                currency: z.string(),
                itemCount: z.int(),
              })
              .strict(),
          ),
          nextCursor: z.string().nullable(),
        })
        .strict(),
    })
    .strict()
    .parse(firstBody).result;
  expect(first.items).toHaveLength(1);
  expect(first.items).toEqual([
    {
      orderId: expectedOrderIds[0],
      orderNumber: orderNumbers.get(expectedOrderIds[0] ?? ""),
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 2300,
      currency: "USD",
      itemCount: 1,
    },
  ]);
  expect(first.nextCursor).toBeTruthy();

  const secondResponse = await op("tancommerceListMyOrders", {
    token: owner,
    input: { cursor: first.nextCursor, limit: 1 },
  });
  expect(secondResponse.status).toBe(200);
  const second = z
    .object({
      result: z.object({
        items: z.array(z.object({ orderId: z.string(), orderNumber: z.string() })),
        nextCursor: z.string().nullable(),
      }),
    })
    .parse(await secondResponse.json()).result;
  expect(second.items).toHaveLength(1);
  expect(second.items[0]).toEqual({
    orderId: expectedOrderIds[1],
    orderNumber: orderNumbers.get(expectedOrderIds[1] ?? ""),
  });
  expect(second.nextCursor).toBeNull();
  expect(new Set([first.items[0]?.orderId, second.items[0]?.orderId])).toEqual(
    new Set([firstOrderId, secondOrderId]),
  );
  const foreign = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: foreignOrderId },
  });
  const missing = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: "checkout-" + "f".repeat(64) },
  });
  expect(foreign.status).toBe(missing.status);
  expect(foreign.status).toBe(404);
  expect(await foreign.text()).not.toContain(foreignOrderId);
});

it("returns owned details without payment identifiers or shopper email", async () => {
  const orderId = await createOrder(owner, "TC-PRIVATE-DETAIL");
  const response = await op("tancommerceGetMyOrder", { token: owner, input: { orderId } });

  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({
    result: {
      orderId,
      orderNumber: "TC-PRIVATE-DETAIL",
      amount: 2300,
      currency: "USD",
      items: [{ productId: "mug", variantId: "sand", quantity: 1, unitAmount: 2300 }],
    },
  });
  expect(JSON.stringify(body)).not.toContain("private-shopper@example.test");
  expect(JSON.stringify(body)).not.toContain("pi_private");
  expect(JSON.stringify(body)).not.toContain("provider_private");
  expect(JSON.stringify(body)).not.toContain("acct_private");
});

it("returns backordered quantities only through the owning shopper's private order view", async () => {
  const orderId = await createOrder(owner, "TC-BACKORDER-DETAIL", 1);
  const owned = await op("tancommerceGetMyOrder", { token: owner, input: { orderId } });
  const foreign = await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId } });

  expect(owned.status).toBe(200);
  expect(await owned.json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }] },
  });
  expect(foreign.status).toBe(404);
  expect(await foreign.text()).not.toContain(orderId);
});

it("shows completed zero-total orders without inventing a payment", async () => {
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const confirmation = await confirm(
    owner,
    await getQuoteVersion(owner),
    "00000000-0000-4000-8000-000000000001",
  );
  expect(confirmation.status).toBe(200);
  const checkout = z
    .object({
      result: z.object({ id: z.string(), status: z.literal("completed"), orderId: z.string() }),
    })
    .parse(await confirmation.json()).result;
  const response = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: checkout.orderId },
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      orderId: checkout.orderId,
      status: "processing",
      paymentStatus: "no_payment_required",
      amount: 0,
      currency: "USD",
    },
  });
  expect(
    (await getAs(context, { collection: "order", id: checkout.orderId }))?.doc
      .stripePaymentIntentId,
  ).toBe("");
});

it("rejects missing shopper identity and malformed cursor or order input", async () => {
  const anonymousList = await op("tancommerceListMyOrders", { input: {} });
  const anonymousDetail = await op("tancommerceGetMyOrder", {
    input: { orderId: "checkout-" + "a".repeat(64) },
  });
  const invalidCursor = await op("tancommerceListMyOrders", {
    token: owner,
    input: { cursor: "order-from-another-store" },
  });
  const extraDetailField = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: "checkout-" + "a".repeat(64), includePayment: true },
  });

  expect(anonymousList.status).toBe(401);
  expect(anonymousDetail.status).toBe(401);
  expect(invalidCursor.status).toBe(400);
  expect(extraDetailField.status).toBe(400);
});

it("shows only active public fulfillment tracking to the owning shopper", async () => {
  const orderId = await createOrder(owner, "TC-TRACKING");
  const order = await getAs(context, { collection: "order", id: orderId });
  if (!order) {
    throw new Error("Missing order");
  }
  await commitDocument(
    "order",
    orderId,
    {
      ...order.doc,
      fulfillmentLedger: [
        {
          requestId: "00000000-0000-4000-8000-000000000001",
          actorId: "private-staff",
          tracking: {
            carrier: "Parcel",
            number: "ABC123",
            url: "https://carrier.example.test/ABC123",
          },
        },
        {
          requestId: "00000000-0000-4000-8000-000000000002",
          actorId: "private-staff",
          tracking: { carrier: "Hidden", number: "VOID" },
          voided: { actorId: "private-staff" },
        },
        {
          requestId: "00000000-0000-4000-8000-000000000003",
          tracking: { carrier: "Unsafe", number: "UNSAFE", url: "javascript:alert(1)" },
        },
        null,
      ],
    },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const own = await op("tancommerceGetMyOrder", { token: owner, input: { orderId } });
  expect(own.status).toBe(200);
  const body: unknown = await own.json();
  const parsed = z.object({ result: z.object({ shipments: z.array(z.unknown()) }) }).parse(body);
  expect(parsed.result.shipments).toEqual([
    {
      id: "manual-fulfillment:0",
      status: "Fulfilled · Parcel ABC123",
      trackingUrl: "https://carrier.example.test/ABC123",
    },
  ]);
  expect(JSON.stringify(body)).not.toContain("private-staff");
  expect(JSON.stringify(body)).not.toContain("VOID");
  expect(JSON.stringify(body)).not.toContain("UNSAFE");
  const foreign = await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId } });
  expect(foreign.status).toBe(404);
});

it("shows purchase notes only to the owner of a confirmed order", async () => {
  const orderId = await createOrder(owner, "TC-PURCHASE-NOTE");
  const product = await getAs(context, { collection: "product", id: "mug" });
  if (!product) {
    throw new Error("Product missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...product.doc, purchaseNote: "Private instructions" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(product.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const owned = await op("tancommerceGetMyOrder", { token: owner, input: { orderId } });
  expect(owned.status).toBe(200);
  expect(await owned.json()).toMatchObject({ result: { purchaseNotes: ["Private instructions"] } });
  const foreign = await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId } });
  expect(foreign.status).not.toBe(200);
  expect(await foreign.text()).not.toContain("Private instructions");
  const updatedProduct = await getAs(context, { collection: "product", id: "mug" });
  const variant = await getAs(context, { collection: "product_variant", id: "sand" });
  if (!updatedProduct || !variant) {
    throw new Error("Product variation missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...updatedProduct.doc, productType: "variable" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(updatedProduct.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  await commitDocument(
    "product_variant",
    "sand",
    { ...variant.doc, purchaseNote: "Variation instructions" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(variant.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  const overridden = await op("tancommerceGetMyOrder", { token: owner, input: { orderId } });
  expect(await overridden.json()).toMatchObject({
    result: { purchaseNotes: ["Variation instructions"] },
  });
}, 30_000);

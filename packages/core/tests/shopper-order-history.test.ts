import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createCartOps } from "../src/cart.ts";
import {
  confirm,
  confirmShopper,
  context,
  getQuoteVersion,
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

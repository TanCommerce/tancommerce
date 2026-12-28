import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient, CmsApiError } from "@tanstack/cms-client";
import { commitDocument, getAs, listAs } from "@tanstack/cms-core/server";
import { expect, expectTypeOf, it } from "vite-plus/test";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  context,
  op,
  origin,
  owner,
  otherShopper,
  viewer,
  editor,
  staff,
  setItem,
  getQuoteVersion,
  confirmShopper,
  stripeFixture,
  webhookSecret,
  webhook,
  checkoutEvent,
  writeVariant,
} from "./checkout-fixture.ts";
import { vi } from "vite-plus/test";
import type { createCartOps } from "../src/cart.ts";

type Operations = ReturnType<typeof createCartOps>[number];
type ConfirmOperation = Extract<Operations, { name: "tancommerceConfirmCheckout" }>;
type StatusOperation = Extract<Operations, { name: "tancommerceGetCheckoutStatus" }>;

it("retains the operation input and output types at the runtime boundary", () => {
  expectTypeOf<Parameters<ConfirmOperation["run"]>[0]>().toEqualTypeOf<{
    quoteVersion: string;
    requestId: string;
    customerEmail?: string | undefined;
    customerNote?: string | undefined;
    shippingStreet?: { line1: string; line2?: string | undefined } | undefined;
  }>();
  expectTypeOf<Awaited<ReturnType<StatusOperation["run"]>>>().toMatchTypeOf<{
    checkoutId: string;
    paymentStatus:
      | "pending"
      | "paid"
      | "failed"
      | "expired"
      | "partially_refunded"
      | "refunded"
      | "no_payment_required";
    orderId: string | null;
    fulfillmentStatus: "ready" | "exception" | null;
  }>();
});

const cases = [
  ["tancommerceGetCart", "GET", {}],
  ["tancommerceSetCartItem", "POST", { variantId: "sand", quantity: 1 }],
  [
    "tancommerceSetCheckoutDestination",
    "POST",
    { destination: { country: "US", region: "CA", postcode: "94103" } },
  ],
  [
    "tancommerceSetCheckoutBillingDestination",
    "POST",
    { destination: { country: "CA", region: "ON", postcode: "M5V 2T6" } },
  ],
  ["tancommerceApplyCoupon", "POST", { code: "SAVE10" }],
  ["tancommerceRemoveCoupon", "POST", {}],
  ["tancommerceGetCheckoutQuote", "GET", {}],
  ["tancommerceConfirmCheckout", "POST", { quoteVersion: "a".repeat(64), requestId: randomUUID() }],
  ["tancommerceStartCheckout", "POST", { checkoutId: "checkout-" + "a".repeat(64) }],
  ["tancommerceGetCheckoutStatus", "GET", { checkoutId: "checkout-" + "a".repeat(64) }],
  ["tancommerceListMyOrders", "GET", {}],
  ["tancommerceGetMyOrder", "GET", { orderId: "checkout-" + "a".repeat(64) }],
  ["tancommerceListMyOrderNotes", "GET", { orderId: "checkout-" + "a".repeat(64) }],
  ["tancommerceMarkAdminOrderFulfilled", "POST", { orderId: "order-missing" }],
  ["tancommerceBulkFulfillAdminOrders", "POST", { orderIds: ["order-missing"] }],
  ["tancommerceListAdminOrderNotes", "GET", { orderId: "order-missing" }],
  ["tancommerceListAdminCustomerOrderNotes", "GET", { orderId: "order-missing" }],
  [
    "tancommerceAddAdminOrderNote",
    "POST",
    {
      orderId: "order-missing",
      requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      note: "Internal test note.",
    },
  ],
  [
    "tancommerceAddAdminCustomerOrderNote",
    "POST",
    {
      orderId: "order-missing",
      requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      note: "Customer-visible test note.",
    },
  ],
  ["tancommerceCancelCheckout", "POST", { checkoutId: "checkout-" + "a".repeat(64) }],
  ["tancommerceListCheckoutRecovery", "GET", { kind: "payment" }],
  ["tancommerceRetryPaymentConfirmation", "POST", { confirmationId: "missing" }],
  ["tancommerceRetryFulfillment", "POST", { orderId: "missing" }],
] as const;

type OperationInput = Record<
  string,
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<string>
  | { country: string; region?: string; postcode?: string; city?: string }
>;

function client(token?: string) {
  return createCmsClient({
    baseUrl: origin,
    fetch: (input, init) => {
      const request = new Request(input, init);
      const headers = new Headers(request.headers);
      headers.set("origin", origin);
      if (token) {
        headers.set("cookie", "test-session=" + token);
      }
      return createCmsApiHandler()(new Request(request, { headers }));
    },
  });
}

async function result(
  operation: string,
  method: "GET" | "POST",
  input: OperationInput,
  token?: string,
) {
  const response = await op(operation, { method, input, token });
  const body = z
    .object({ result: z.unknown().optional(), error: z.unknown().optional() })
    .parse(await response.json());
  return response.ok ? { result: body.result } : { error: body.error };
}

async function clientResult(operation: string, input: OperationInput, token?: string) {
  try {
    return { result: await client(token).call(operation, input) };
  } catch (error) {
    if (!(error instanceof CmsApiError)) {
      throw error;
    }
    return { error: { code: error.code, message: error.message, details: error.details } };
  }
}

async function seedFulfillableOrder(orderId: string) {
  await commitDocument(
    "order",
    orderId,
    {
      orderNumber: `TC-${orderId}`,
      checkoutAttemptId: orderId,
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "sand", quantity: 1, unitAmount: 4600 }],
      status: "paid",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );
  await commitDocument(
    "checkout_attempt",
    orderId,
    {
      cartKey: `cart:${orderId}`,
      expiresAt: Date.now() + 60_000,
      variantIds: ["sand"],
      quote: {
        version: "a".repeat(64),
        currency: "USD",
        subtotal: 4600,
        payableAmount: 4600,
        items: [{ variantId: "sand", quantity: 1 }],
      },
      paymentStatus: "paid",
      reservationState: "consumed",
      published: false,
    },
    { ctx: context },
  );
}

it("matches validation and anonymous authorization for all checkout operations", async () => {
  for (const [name, method, input] of cases) {
    for (const data of [input, { ...input, unexpected: true }]) {
      expect(await clientResult(name, data)).toEqual(await result(name, method, data));
    }
  }
  for (const collection of [
    "cart",
    "checkout_attempt",
    "order",
    "order_note",
    "customer_order_note",
    "payment_confirmation",
  ]) {
    expect((await listAs(context, { collection })).items).toHaveLength(0);
  }
}, 20_000);

it("matches owner and staff operations on unchanged state through both transports", async () => {
  await setItem(owner, "sand", 1);
  const version = await getQuoteVersion(owner);
  for (const [name, method, input] of cases) {
    const token = name.includes("Recovery") || name.includes("Retry") ? staff : owner;
    const data =
      name === "tancommerceConfirmCheckout" ? { ...input, quoteVersion: version } : input;
    if (name === "tancommerceSetCartItem" || name === "tancommerceConfirmCheckout") {
      continue;
    }
    expect(await clientResult(name, data, token)).toEqual(await result(name, method, data, token));
  }
  const before = await getAs(context, { collection: "product_variant", id: "sand" });
  expect(before?.doc.inventory).toBe(4);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
}, 20_000);

it("matches denied staff recovery actions and preserves records", async () => {
  for (const [name, method, input] of cases.slice(7)) {
    for (const token of [owner, editor]) {
      expect(await clientResult(name, input, token)).toEqual(
        await result(name, method, input, token),
      );
    }
  }
  for (const collection of [
    "checkout_attempt",
    "order",
    "order_note",
    "customer_order_note",
    "payment_confirmation",
  ]) {
    expect((await listAs(context, { collection })).items).toHaveLength(0);
  }
}, 20_000);

it("matches invalid inputs for authenticated shoppers and staff", async () => {
  for (const [name, method, input] of cases) {
    const invalid = { ...input, unexpected: true };
    for (const token of [owner, staff]) {
      const direct = await result(name, method, invalid, token);
      expect(direct).toHaveProperty("error");
      expect(await clientResult(name, invalid, token)).toEqual(direct);
    }
  }
  for (const collection of [
    "cart",
    "checkout_attempt",
    "order",
    "order_note",
    "customer_order_note",
    "payment_confirmation",
  ]) {
    expect((await listAs(context, { collection })).items).toHaveLength(0);
  }
}, 20_000);

it("completes eligible orders through HTTP and the typed CMS client", async () => {
  const httpOrderId = "order-http-complete";
  const clientOrderId = "order-client-complete";
  await seedFulfillableOrder(httpOrderId);
  await seedFulfillableOrder(clientOrderId);

  expect(
    await result("tancommerceMarkAdminOrderFulfilled", "POST", { orderId: httpOrderId }, staff),
  ).toEqual({ result: { status: "fulfilled" } });
  expect(
    await clientResult("tancommerceMarkAdminOrderFulfilled", { orderId: clientOrderId }, staff),
  ).toEqual({ result: { status: "fulfilled" } });

  expect(
    await clientResult("tancommerceMarkAdminOrderFulfilled", { orderId: httpOrderId }, staff),
  ).toEqual({ result: { status: "already_fulfilled" } });
  expect(
    await result("tancommerceMarkAdminOrderFulfilled", "POST", { orderId: clientOrderId }, staff),
  ).toEqual({ result: { status: "already_fulfilled" } });
  expect(
    await result("tancommerceGetAdminOrder", "GET", { orderId: httpOrderId }, staff),
  ).toMatchObject({ result: { status: "fulfilled", paymentStatus: "paid" } });
  expect(
    await clientResult("tancommerceGetAdminOrder", { orderId: clientOrderId }, staff),
  ).toMatchObject({ result: { status: "fulfilled", paymentStatus: "paid" } });
});

it("adds and reads private order notes consistently through HTTP and the typed CMS client", async () => {
  const orderId = "order-transport-note";
  const requestId = randomUUID();
  await seedFulfillableOrder(orderId);
  const input = { orderId, requestId, note: " Confirm delivery window. " };

  const created = await result("tancommerceAddAdminOrderNote", "POST", input, staff);
  expect(created).toMatchObject({
    result: {
      status: "added",
      note: {
        orderId,
        authorId: "staff",
        note: "Confirm delivery window.",
        createdAt: expect.any(String),
      },
    },
  });
  const createdNote = z.object({ result: z.object({ note: z.unknown() }) }).parse(created)
    .result.note;
  await expect(clientResult("tancommerceAddAdminOrderNote", input, staff)).resolves.toMatchObject({
    result: {
      status: "already_added",
      note: createdNote,
    },
  });

  const httpNotes = await result("tancommerceListAdminOrderNotes", "GET", { orderId }, staff);
  expect(await clientResult("tancommerceListAdminOrderNotes", { orderId }, staff)).toEqual(
    httpNotes,
  );
  expect(httpNotes).toMatchObject({
    result: {
      items: [
        {
          orderId,
          authorId: "staff",
          note: "Confirm delivery window.",
          createdAt: expect.any(String),
        },
      ],
      nextCursor: null,
    },
  });
  expect((await listAs(context, { collection: "order_note" })).items).toHaveLength(1);

  const denied = await result("tancommerceAddAdminOrderNote", "POST", input, owner);
  expect(denied).toHaveProperty("error");
  expect(await clientResult("tancommerceAddAdminOrderNote", input, owner)).toEqual(denied);
  const foreignStaffNotes = await result(
    "tancommerceListAdminOrderNotes",
    "GET",
    { orderId },
    viewer,
  );
  expect(foreignStaffNotes).toMatchObject({ error: { code: "NOT_FOUND" } });
  const readOnlyWriter = await result("tancommerceAddAdminOrderNote", "POST", input, viewer);
  expect(readOnlyWriter).toMatchObject({ error: { code: "FORBIDDEN" } });
});

it("denies order completion to a read-only CMS viewer over both transports", async () => {
  const input = { orderId: "order-missing" };
  const direct = await result("tancommerceMarkAdminOrderFulfilled", "POST", input, viewer);
  expect(direct).toMatchObject({
    error: { code: "FORBIDDEN", message: "Order completion requires the CMS publish permission." },
  });
  expect(await clientResult("tancommerceMarkAdminOrderFulfilled", input, viewer)).toEqual(direct);
});

it("matches idempotent cart writes and confirmation across transports", async () => {
  const input = { variantId: "sand", quantity: 1 };
  expect(await clientResult("tancommerceSetCartItem", input, owner)).toEqual(
    await result("tancommerceSetCartItem", "POST", input, owner),
  );
  const confirmation = { quoteVersion: await getQuoteVersion(owner), requestId: randomUUID() };
  const first = await result("tancommerceConfirmCheckout", "POST", confirmation, owner);
  expect(first).toHaveProperty("result");
  expect(await clientResult("tancommerceConfirmCheckout", confirmation, owner)).toEqual(first);
  expect((await listAs(context, { collection: "cart" })).items).toHaveLength(1);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(1);
}, 20_000);

it("matches Stripe start, status, and cancellation using the same held checkout", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const input = { checkoutId: checkout.id };
  for (const [name, method] of [
    ["tancommerceStartCheckout", "POST"],
    ["tancommerceGetCheckoutStatus", "GET"],
    ["tancommerceCancelCheckout", "POST"],
  ] as const) {
    const direct = await result(name, method, input, otherShopper);
    expect(direct).toHaveProperty("error");
    expect(await clientResult(name, input, otherShopper)).toEqual(direct);
  }
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .reservationState,
  ).toBe("held");
  expect(stripe.created.size).toBe(0);
  const startInput = { ...input, customerEmail: "shopper@example.com" };
  const invalidEmail = { ...input, customerEmail: "invalid email" };
  expect(await clientResult("tancommerceStartCheckout", invalidEmail, owner)).toEqual(
    await result("tancommerceStartCheckout", "POST", invalidEmail, owner),
  );
  const started = await result("tancommerceStartCheckout", "POST", startInput, owner);
  expect(started).toHaveProperty("result");
  expect(await clientResult("tancommerceStartCheckout", startInput, owner)).toEqual(started);
  expect(stripe.created.size).toBe(1);
  expect(stripe.creates[0]?.form.get("customer_email")).toBe("shopper@example.com");
  expect(await clientResult("tancommerceGetCheckoutStatus", input, owner)).toEqual(
    await result("tancommerceGetCheckoutStatus", "GET", input, owner),
  );
  const cancelled = await result("tancommerceCancelCheckout", "POST", input, owner);
  expect(cancelled).toMatchObject({ result: { outcome: "cancelled" } });
  expect(await clientResult("tancommerceCancelCheckout", input, owner)).toEqual(cancelled);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .reservationState,
  ).toBe("released");
}, 20_000);

it("matches successful staff payment and fulfillment retries without duplicate effects", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect(
    (
      await op("tancommerceStartCheckout", {
        token: owner,
        method: "POST",
        input: { checkoutId: checkout.id },
      })
    ).status,
  ).toBe(200);
  const [session] = stripe.created.values();
  expect((await webhook(checkoutEvent("evt_parity", session))).status).toBe(503);
  const receipt = (await listAs(context, { collection: "payment_confirmation" })).items[0];
  stripe.capture(session);
  await writeVariant("sand", { inventory: 0 });
  const payment = { confirmationId: receipt.id };
  const paid = await result("tancommerceRetryPaymentConfirmation", "POST", payment, staff);
  expect(paid).toMatchObject({ result: { processingState: "processed" } });
  expect(await clientResult("tancommerceRetryPaymentConfirmation", payment, staff)).toEqual(paid);
  await writeVariant("sand", { inventory: 1 });
  const order = { orderId: checkout.id };
  const fulfilled = await result("tancommerceRetryFulfillment", "POST", order, staff);
  expect(fulfilled).toMatchObject({ result: { fulfillmentStatus: "ready" } });
  expect(await clientResult("tancommerceRetryFulfillment", order, staff)).toEqual(fulfilled);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
}, 20_000);

it("exports only individually authorized order summaries through both transports", async () => {
  await seedFulfillableOrder("export-http");
  await seedFulfillableOrder("export-client");
  const direct = await result(
    "tancommerceExportAdminOrderSummaries",
    "POST",
    {
      orderIds: ["export-http", "export-client"],
    },
    staff,
  );
  expect(direct).toMatchObject({
    result: { count: 2, csv: expect.stringContaining("TC-export-http") },
  });
  expect(
    await clientResult(
      "tancommerceExportAdminOrderSummaries",
      {
        orderIds: ["export-http", "export-client"],
      },
      staff,
    ),
  ).toEqual(direct);
  expect(
    await result(
      "tancommerceExportAdminOrderSummaries",
      "POST",
      {
        orderIds: ["export-http"],
      },
      viewer,
    ),
  ).toHaveProperty("error");
  expect(
    await result(
      "tancommerceExportAdminOrderSummaries",
      "POST",
      {
        orderIds: ["export-http", "missing"],
      },
      staff,
    ),
  ).toHaveProperty("error");
  expect(
    await result(
      "tancommerceExportAdminOrderSummaries",
      "POST",
      {
        orderIds: ["export-http", "export-http"],
      },
      staff,
    ),
  ).toHaveProperty("error");
});

it("fulfills a bounded batch independently through HTTP and the typed client", async () => {
  await seedFulfillableOrder("bulk-http");
  await seedFulfillableOrder("bulk-client");
  expect(
    await result(
      "tancommerceBulkFulfillAdminOrders",
      "POST",
      {
        orderIds: ["bulk-http", "bulk-missing"],
      },
      staff,
    ),
  ).toEqual({
    result: {
      results: [
        { orderId: "bulk-http", status: "fulfilled" },
        { orderId: "bulk-missing", status: "not_found" },
      ],
    },
  });
  expect(
    await clientResult(
      "tancommerceBulkFulfillAdminOrders",
      {
        orderIds: ["bulk-client", "bulk-http"],
      },
      staff,
    ),
  ).toEqual({
    result: {
      results: [
        { orderId: "bulk-client", status: "fulfilled" },
        { orderId: "bulk-http", status: "already_fulfilled" },
      ],
    },
  });
  expect(
    await result(
      "tancommerceBulkFulfillAdminOrders",
      "POST",
      {
        orderIds: ["bulk-http"],
      },
      viewer,
    ),
  ).toHaveProperty("error");
  for (const orderIds of [
    [],
    ["bulk-http", "bulk-http"],
    Array.from({ length: 26 }, (_, i) => String(i)),
  ]) {
    expect(
      await result("tancommerceBulkFulfillAdminOrders", "POST", { orderIds }, staff),
    ).toHaveProperty("error");
  }
});

it("exports authorized order lines without customer or cost data through both transports", async () => {
  await seedFulfillableOrder("lines-http");
  await seedFulfillableOrder("lines-client");
  const input = { orderIds: ["lines-http", "lines-client"] };
  const direct = await result("tancommerceExportAdminOrderLines", "POST", input, staff);
  expect(direct).toMatchObject({
    result: { count: 2, csv: expect.stringContaining("TC-lines-http") },
  });
  expect(await clientResult("tancommerceExportAdminOrderLines", input, staff)).toEqual(direct);
  const { csv } = z.object({ csv: z.string() }).parse(direct.result);
  expect(csv).toContain("Variant ID,Quantity,Refunded quantity,Unit amount");
  expect(csv).toContain("sand,1,0,4600");
  expect(csv).not.toMatch(/customer|email|cost|payment intent/i);
  for (const [data, token] of [
    [input, viewer],
    [{ orderIds: ["lines-http", "missing"] }, staff],
    [{ orderIds: ["lines-http", "lines-http"] }, staff],
  ] as const) {
    expect(await result("tancommerceExportAdminOrderLines", "POST", data, token)).toHaveProperty(
      "error",
    );
  }
});

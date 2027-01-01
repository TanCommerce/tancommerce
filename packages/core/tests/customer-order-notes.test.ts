import {
  commitDocument,
  getAs,
  listAs,
  publicContext,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { setMailAdapter } from "../src/mail.ts";
import {
  confirmShopper,
  context,
  grantedStaff,
  op,
  otherShopper,
  owner,
  setItem,
  staff,
  viewer,
} from "./checkout-fixture.ts";

async function createOrder(shopper: string, orderNumber: string) {
  expect((await setItem(shopper, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(shopper);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("The checkout attempt is missing.");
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
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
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

async function createOrderWithoutEmail(orderId: string) {
  await commitDocument(
    "order",
    orderId,
    {
      checkoutAttemptId: orderId,
      orderNumber: "TC-NOTE-NO-EMAIL",
      amount: 0,
      currency: "USD",
      items: [],
      status: "paid",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  return orderId;
}

it("queues customer notes to the saved order contact and exposes them only to the owner", async () => {
  const orderId = await createOrder(owner, "TC-CUSTOMER-NOTE");
  const templateSettings = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: {
      identity: { name: "", from: "", replyTo: "" },
      templates: {
        customerOrderConfirmation: { subject: "", additionalContent: "" },
        customerOrderCompleted: { subject: "", additionalContent: "" },
        customerOrderNote: {
          subject: "Update for {order_number}",
          additionalContent: "Contact support if needed.",
        },
        customerOrderRefund: { subject: "", additionalContent: "" },
      },
      expectedVersion: "0",
    },
  });
  expect(templateSettings.status, await templateSettings.clone().text()).toBe(200);
  const sent = new Map<string, string>();
  const messages: Array<{
    to: string | Array<string>;
    subject: string;
    text: string;
    html?: string;
    idempotencyKey?: string;
  }> = [];
  setMailAdapter({
    async send(message) {
      if (!message.idempotencyKey?.startsWith("tancommerce-order-note-")) {
        return { id: "order-confirmation" };
      }
      const key = message.idempotencyKey ?? "missing-key";
      if (!sent.has(key)) {
        sent.set(key, "mail-1");
        messages.push(message);
      }
      return { id: sent.get(key) };
    },
  });
  try {
    const created = await op("tancommerceAddAdminCustomerOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "11111111-1111-4111-8111-111111111111",
        note: "  Your parcel is ready for collection.  ",
      },
    });
    expect(created.status).toBe(200);
    const createdBody = z
      .object({
        result: z.object({ status: z.literal("queued"), note: z.object({ noteId: z.string() }) }),
      })
      .parse(await created.json()).result;
    expect((await runEventDispatch()).delivered).toBeGreaterThan(0);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      to: "private-shopper@example.test",
      subject: "Update for TC-CUSTOMER-NOTE",
      text: "A note has been added to your order:\n\nYour parcel is ready for collection.\n\nContact support if needed.",
      html: expect.stringContaining("Contact support if needed."),
      idempotencyKey: `tancommerce-order-note-${createdBody.note.noteId}`,
    });

    const replay = await op("tancommerceAddAdminCustomerOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "11111111-1111-4111-8111-111111111111",
        note: "Your parcel is ready for collection.",
      },
    });
    expect(await replay.json()).toMatchObject({ result: { status: "already_queued" } });
    await runEventDispatch();
    expect(messages).toHaveLength(1);
    const reusedId = await op("tancommerceAddAdminCustomerOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "11111111-1111-4111-8111-111111111111",
        note: "Changed note text cannot reuse this request ID.",
      },
    });
    expect(reusedId.status).toBe(409);

    const internal = await op("tancommerceAddAdminOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "22222222-2222-4222-8222-222222222222",
        note: "Warehouse callback: 10:30.",
      },
    });
    expect(internal.status).toBe(200);

    const shopperNotes = await op("tancommerceListMyOrderNotes", {
      token: owner,
      input: { orderId },
    });
    expect(shopperNotes.status).toBe(200);
    const visible = await shopperNotes.json();
    expect(visible).toMatchObject({
      result: {
        items: [
          {
            noteId: createdBody.note.noteId,
            note: "Your parcel is ready for collection.",
          },
        ],
        nextCursor: null,
      },
    });
    expect(JSON.stringify(visible)).not.toContain("Warehouse callback");
    expect(JSON.stringify(visible)).not.toContain("private-shopper@example.test");
    expect(JSON.stringify(visible)).not.toContain("authorId");

    const foreign = await op("tancommerceListMyOrderNotes", {
      token: otherShopper,
      input: { orderId },
    });
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain(orderId);
    const foreignStaff = await op("tancommerceListAdminCustomerOrderNotes", {
      token: viewer,
      input: { orderId },
    });
    expect(foreignStaff.status).toBe(404);
    const staffWithoutOrderGrant = await op("tancommerceAddAdminCustomerOrderNote", {
      token: grantedStaff,
      method: "POST",
      input: {
        orderId,
        requestId: "88888888-8888-4888-8888-888888888888",
        note: "A staff role alone does not grant this order.",
      },
    });
    expect(staffWithoutOrderGrant.status).toBe(404);
    const deniedWriter = await op("tancommerceAddAdminCustomerOrderNote", {
      token: viewer,
      method: "POST",
      input: {
        orderId,
        requestId: "55555555-5555-4555-8555-555555555555",
        note: "A viewer cannot send a customer note.",
      },
    });
    expect(deniedWriter.status).toBe(403);
    expect(
      (await listAs(publicContext(), { collection: "customer_order_note" })).items,
    ).toHaveLength(0);
    expect(
      await getAs(publicContext(), {
        collection: "customer_order_note",
        id: createdBody.note.noteId,
      }),
    ).toBeNull();
  } finally {
    setMailAdapter(null);
  }
});

it("retries failed customer note delivery with the same adapter idempotency key", async () => {
  const orderId = await createOrder(owner, "TC-NOTE-RETRY");
  const accepted = new Set<string>();
  const attempts: Array<string | undefined> = [];
  setMailAdapter({
    async send(message) {
      if (message.subject !== "A note about your order") {
        return { id: "order-confirmation" };
      }
      attempts.push(message.idempotencyKey);
      const key = message.idempotencyKey ?? "missing-key";
      if (!accepted.has(key)) {
        accepted.add(key);
        throw new Error("private recipient detail");
      }
      return { id: "mail-accepted-on-first-attempt" };
    },
  });
  try {
    const created = await op("tancommerceAddAdminCustomerOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "33333333-3333-4333-8333-333333333333",
        note: "Delivery retry test.",
      },
    });
    expect(created.status).toBe(200);
    expect((await runEventDispatch()).retried).toBe(1);
    expect(
      (await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() })).delivered,
    ).toBeGreaterThan(0);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBeTruthy();
    expect(attempts[1]).toBe(attempts[0]);
    expect(accepted.size).toBe(1);
  } finally {
    setMailAdapter(null);
  }
});

it("returns explicit unsupported outcomes when customer delivery is unconfigured", async () => {
  const orderId = await createOrder(owner, "TC-NOTE-NO-MAIL");
  setMailAdapter(null);
  const response = await op("tancommerceAddAdminCustomerOrderNote", {
    token: staff,
    method: "POST",
    input: {
      orderId,
      requestId: "44444444-4444-4444-8444-444444444444",
      note: "This must not be saved without delivery.",
    },
  });
  expect(response.status).toBe(501);
  expect(await response.text()).not.toContain("private-shopper@example.test");
  const anonymous = await op("tancommerceAddAdminCustomerOrderNote", {
    method: "POST",
    input: {
      orderId,
      requestId: "77777777-7777-4777-8777-777777777777",
      note: "Authorization must be checked first.",
    },
  });
  expect(anonymous.status).toBe(403);
  expect(await anonymous.text()).not.toContain("not configured");
  expect((await listAs(context, { collection: "customer_order_note" })).items).toHaveLength(0);
});

it("rejects missing delivery addresses without storing a customer note", async () => {
  const orderId = await createOrderWithoutEmail("order-note-no-email");
  setMailAdapter({
    async send() {
      return { id: "unused" };
    },
  });
  try {
    const response = await op("tancommerceAddAdminCustomerOrderNote", {
      token: staff,
      method: "POST",
      input: {
        orderId,
        requestId: "66666666-6666-4666-8666-666666666666",
        note: "This requires a deliverable order address.",
      },
    });
    expect(response.status).toBe(501);
    expect(await response.text()).not.toContain("private-shopper");
    expect((await listAs(context, { collection: "customer_order_note" })).items).toHaveLength(0);
  } finally {
    setMailAdapter(null);
  }
});

it("stores customer notes without sending when that notification is disabled", async () => {
  const sent: Array<string> = [];
  setMailAdapter({
    async send(message) {
      sent.push(message.subject);
      return {};
    },
  });
  const orderId = await createOrder(owner, "TC-NOTE-DISABLED");
  await runEventDispatch();
  const settings = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: {
      identity: { name: "", from: "", replyTo: "" },
      notifications: {
        customerOrderConfirmation: true,
        customerOrderCompleted: true,
        customerOrderNote: false,
        customerOrderRefund: true,
      },
      expectedVersion: "0",
    },
  });
  expect(settings.status, await settings.clone().text()).toBe(200);
  sent.length = 0;
  setMailAdapter(null);

  const created = await op("tancommerceAddAdminCustomerOrderNote", {
    token: staff,
    method: "POST",
    input: {
      orderId,
      requestId: "99999999-9999-4999-8999-999999999999",
      note: "Your order is ready for collection.",
    },
  });
  expect(created.status, await created.clone().text()).toBe(200);
  expect(await runEventDispatch()).toMatchObject({ delivered: expect.any(Number), retried: 0 });
  expect(sent).toEqual([]);
  const shopperNotes = await op("tancommerceListMyOrderNotes", {
    token: owner,
    input: { orderId },
  });
  expect(await shopperNotes.json()).toMatchObject({
    result: {
      items: [{ note: "Your order is ready for collection." }],
      nextCursor: null,
    },
  });
});

import { createHash, randomUUID } from "node:crypto";
import {
  commitDocument,
  getStorage,
  runEventDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { setMailAdapter } from "../src/mail.ts";
import { readAuthorizedStoreOrder } from "../src/order-administration.ts";
import { stripeOrderDisputeCollection } from "../src/collections/index.ts";
import {
  checkoutEvent,
  checkoutReportOrders,
  confirmShopper,
  disputeRecipients,
  renewalDisputeRecipients,
  signupDisputeRecipients,
  context,
  owner,
  op,
  staff,
  shippingBook,
  shippingLookup,
  writeVariant,
  stripeRefundFixture,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

stripeRefundFixture.enabled = true;
afterAll(() => {
  stripeRefundFixture.enabled = false;
});
afterEach(() => setMailAdapter(null));

it("records verified Stripe dispute observations once per delivery for a captured order", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stripe = stripeFixture();
  const send = vi.fn(async () => ({}));
  send.mockRejectedValueOnce(new Error("Mail transport unavailable"));
  setMailAdapter({ send });
  disputeRecipients.mockReturnValue(["staff@example.test", "staff@example.test"]);
  await writeVariant("sand", { trackInventory: true });
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);

  const dispute = {
    id: "du_fixture",
    object: "dispute",
    livemode: false,
    status: "needs_response",
    reason: "fraudulent",
    amount: 2300,
    currency: "usd",
    payment_intent: "pi_" + session.id,
    evidence_details: { due_by: 1_900_000_000 },
    evidence: { customer_name: "Sensitive Name" },
  };
  let sessionCurrency = "eur";
  const sessionLookups: Array<string | null> = [];
  const fallback = stripe.fetchStripe.getMockImplementation();
  const readDispute = vi.fn(() => Response.json(dispute));
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/v1/invoice_payments") {
      return Response.json({ has_more: false, data: [] });
    }
    if (url.pathname === "/v1/checkout/sessions") {
      sessionLookups.push(url.searchParams.get("payment_intent"));
      return Response.json({
        has_more: false,
        data: [
          {
            ...session,
            object: "checkout.session",
            currency: sessionCurrency,
            payment_status: "paid",
            payment_intent: dispute.payment_intent,
          },
        ],
      });
    }
    if (url.pathname === `/v1/disputes/${dispute.id}`) {
      return readDispute();
    }
    if (!fallback) {
      throw new Error("Stripe fixture is missing.");
    }
    return fallback(input, init);
  });
  const event = (id: string, type: string, account?: string) =>
    JSON.stringify({
      id,
      type,
      account,
      created: 1_800_000_000,
      livemode: false,
      data: { object: { id: dispute.id, object: "dispute", amount: 1 } },
    });
  const storage = await getStorage();
  const observations = () =>
    storage.queryDocuments({ collections: [stripeOrderDisputeCollection.name] });

  const created = event("evt_disputecreated", "charge.dispute.created");
  expect((await webhook(created, created + " ")).status).toBe(400);
  expect(
    (await webhook(event("evt_connect", "charge.dispute.created", "acct_seller"))).status,
  ).toBe(204);
  expect(readDispute).not.toHaveBeenCalled();
  expect((await webhook(created)).status).toBe(204);
  sessionCurrency = "usd";
  expect((await webhook(created)).status).toBe(503);
  expect((await observations()).items).toHaveLength(0);
  await runEventDispatch();
  expect(send).not.toHaveBeenCalled();
  expect(sessionLookups).toEqual([dispute.payment_intent, dispute.payment_intent]);
  expect((await webhook(checkoutEvent("evt_purchase", session))).status).toBe(204);
  stripe.settings.account = "acct_foreign";
  expect((await webhook(created)).status).toBe(204);
  expect((await observations()).items).toHaveLength(0);

  stripe.settings.account = "acct_fixture";
  expect((await webhook(created)).status).toBe(204);
  expect((await webhook(created)).status).toBe(204);
  expect(readDispute).toHaveBeenCalledTimes(4);
  expect((await webhook(event("evt_disputeupdate", "charge.dispute.updated"))).status).toBe(204);
  expect(readDispute).toHaveBeenCalledTimes(5);
  expect((await runEventDispatch()).retried).toBe(1);
  await runEventDispatch({ now: new Date(Date.now() + 3_600_000).toISOString() });
  expect(disputeRecipients).toHaveBeenLastCalledWith({
    storeId: "tancommerce",
    orderId: checkout.id,
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: "staff@example.test",
      text: expect.stringContaining(new Date(1_900_000_000 * 1000).toISOString()),
      idempotencyKey: expect.stringMatching(/^tancommerce-stripe-dispute-/),
    }),
  );
  checkoutReportOrders.add(checkout.id);
  const date = new Date().toISOString().slice(0, 10);
  const readReport = async () => {
    const response = await op("tancommerceGetOrderStatusReport", {
      token: staff,
      input: { startDate: date, endDate: date },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  dispute.status = "lost";
  dispute.amount = 1100;
  expect((await webhook(event("evt_disputelost", "charge.dispute.closed"))).status).toBe(204);
  expect((await webhook(event("evt_disputelostagain", "charge.dispute.updated"))).status).toBe(204);
  expect(readDispute).toHaveBeenCalledTimes(7);
  const readDetail = async () => {
    const response = await op("tancommerceGetAdminOrder", {
      token: staff,
      input: { orderId: checkout.id },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(await readDetail()).toMatchObject({
    result: {
      stripeDisputeBalance: { lostAmount: 1100, netCollectedAmount: 1200 },
      refundedAmount: 0,
    },
  });
  expect(await readReport()).toMatchObject({
    result: {
      orderMoneyByCurrency: [
        {
          currency: "USD",
          orderTotalAmount: 2300,
          recordedRefundAmount: 0,
          stripeDisputeLostAmount: 1100,
          netAfterRefundsAndDisputes: 1200,
        },
      ],
    },
  });
  const refund = await op("tancommerceRequestStripeOrderRefund", {
    token: staff,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 1201 },
  });
  expect(refund.status).toBe(409);
  expect(await refund.text()).toContain("Stripe refund exceeds the remaining order amount.");

  const order = await storage.getDocument("order", checkout.id);
  if (!order) {
    throw new Error("The fixture order is missing.");
  }
  const savedPricing = z
    .object({
      adjustments: z.record(z.string(), z.json()),
    })
    .passthrough()
    .parse(order.doc.pricingSnapshot);
  await commitDocument(
    "order",
    checkout.id,
    {
      ...order.doc,
      pricingSnapshot: {
        ...savedPricing,
        adjustments: {
          ...savedPricing.adjustments,
          shippingPackages: [
            { id: "relay", amount: 0, carrier: "chowdeck-relay" },
            { id: "fez", amount: 0, carrier: "fez-delivery" },
          ],
        },
      },
    },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(order.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  shippingBook.mockResolvedValue({ reference: "fixture-booking", status: "in_transit" });
  const book = (packageId: string) =>
    op("tancommerceBookOrderShipment", {
      token: staff,
      method: "POST",
      input: { orderId: checkout.id, packageId },
    });
  expect((await book("relay")).status).toBe(200);
  dispute.amount = 2300;
  expect((await webhook(event("evt_disputefullloss", "charge.dispute.updated"))).status).toBe(204);
  expect(await readDetail()).toMatchObject({
    result: {
      stripeDisputeBalance: { lostAmount: 2300, netCollectedAmount: 0 },
      fulfillmentBlockedByDispute: true,
    },
  });
  const fulfill = () =>
    op("tancommerceRecordAdminOrderFulfillment", {
      token: staff,
      method: "POST",
      input: {
        orderId: checkout.id,
        requestId: randomUUID(),
        lines: [{ variantId: "sand", quantity: 1 }],
      },
    });
  const complete = () =>
    op("tancommerceMarkAdminOrderFulfilled", {
      token: staff,
      method: "POST",
      input: { orderId: checkout.id },
    });
  for (const response of [await book("fez"), await fulfill(), await complete()]) {
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("A Stripe dispute loss leaves no collected balance");
  }
  const bulk = await op("tancommerceBulkFulfillAdminOrders", {
    token: staff,
    method: "POST",
    input: { orderIds: [checkout.id] },
  });
  expect(await bulk.json()).toMatchObject({
    result: { results: [{ orderId: checkout.id, status: "ineligible" }] },
  });
  expect(shippingBook).toHaveBeenCalledTimes(1);
  expect((await book("relay")).status).toBe(200);
  expect(shippingBook).toHaveBeenCalledTimes(1);
  shippingLookup.mockResolvedValue({ reference: "fixture-booking", status: "delivered" });
  const refreshed = await op("tancommerceRefreshOrderShipment", {
    token: staff,
    method: "POST",
    input: { orderId: checkout.id, packageId: "relay" },
  });
  expect(refreshed.status).toBe(200);
  expect(shippingLookup).toHaveBeenCalledTimes(1);

  expect(readDispute).toHaveBeenCalledTimes(8);
  const base = { orderId: checkout.id, includeStripeDisputes: true };
  await commitDocument(
    stripeOrderDisputeCollection.name,
    "foreign-dispute-evidence",
    {
      published: false,
      orderId: checkout.id,
      disputeId: "du_foreign",
      stripeAccountId: "acct_foreign",
      livemode: false,
      eventId: "evt_foreign",
      eventCreated: 1_900_000_000,
      status: "needs_response",
      amount: 2300,
      currency: "USD",
    },
    { ctx: systemContext("staff dispute scope fixture") },
  );
  await expect(readAuthorizedStoreOrder({ ...base, authorize: async () => false })).rejects.toThrow(
    "Order not found",
  );
  await expect(
    readAuthorizedStoreOrder({ ...base, authorize: async () => true }),
  ).resolves.toMatchObject({
    stripeDisputes: [
      {
        disputeId: "du_fixture",
        status: "lost",
        amount: 1100,
        currency: "USD",
        evidenceDueAt: new Date(1_900_000_000 * 1000).toISOString(),
      },
    ],
  });
  dispute.status = "won";
  dispute.evidence_details.due_by = 0;
  expect((await webhook(event("evt_disputeclosed", "charge.dispute.closed"))).status).toBe(204);

  dispute.status = "lost";
  expect((await webhook(event("evt_disputelateloss", "charge.dispute.updated"))).status).toBe(204);
  expect(await readDetail()).not.toHaveProperty("result.stripeDisputeBalance");
  expect(await readReport()).toMatchObject({
    result: {
      orderMoneyByCurrency: [
        {
          currency: "USD",
          stripeDisputeLostAmount: 0,
          netAfterRefundsAndDisputes: 2300,
        },
      ],
    },
  });
  expect((await book("fez")).status).toBe(200);
  expect((await fulfill()).status).toBe(200);
  dispute.status = "won";
  const { items } = await observations();
  expect(items).toHaveLength(8);
  expect(items.filter(({ doc }) => doc.stripeAccountId === "acct_fixture")).toHaveLength(7);
  const details = await readAuthorizedStoreOrder({ ...base, authorize: async () => true });
  expect(details.stripeDisputes).toEqual([
    {
      disputeId: "du_fixture",
      status: "won",
      amount: 2300,
      currency: "USD",
      evidenceDueAt: undefined,
      reason: "fraudulent",
    },
  ]);
  expect(JSON.stringify(details)).not.toContain("acct_fixture");
  expect(items.map(({ doc }) => doc)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        orderId: checkout.id,
        amount: 2300,
        status: "needs_response",
        evidenceDueAt: new Date(1_900_000_000 * 1000).toISOString(),
        published: false,
      }),
      expect.objectContaining({ orderId: checkout.id, status: "won", published: false }),
    ]),
  );
  expect(JSON.stringify(items)).not.toContain("Sensitive Name");

  dispute.id = "du_firstseenclosed";
  expect((await webhook(event("evt_firstseenclosed", "charge.dispute.closed"))).status).toBe(204);
  await runEventDispatch();
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: expect.stringContaining("resolved the dispute in your favor"),
    }),
  );
}, 20_000);

it("alerts authorized staff only for a Stripe renewal matched to the local billing account", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stripe = stripeFixture();
  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  renewalDisputeRecipients.mockReturnValue(["billing@example.test"]);
  const fallback = stripe.fetchStripe.getMockImplementation();
  const dispute = {
    id: "du_renewal",
    object: "dispute",
    status: "needs_response",
    livemode: false,
    payment_intent: "pi_renewal",
    amount: 1100,
    currency: "usd",
    evidence_details: { due_by: 1_900_000_000 },
  };
  const invoice = {
    id: "in_renewal",
    livemode: false,
    billing_reason: "subscription_cycle",
    status: "paid",
    currency: "usd",
    customer: "cus_renewal",
    parent: { subscription_details: { subscription: "sub_renewal" } },
  };
  let morePayments = false;
  const paymentQueries: Array<URLSearchParams> = [];
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/v1/disputes/du_renewal") {
      return Response.json(dispute);
    }
    if (url.pathname === "/v1/invoice_payments") {
      paymentQueries.push(url.searchParams);
      return Response.json({
        has_more: morePayments,
        data: [
          {
            object: "invoice_payment",
            livemode: false,
            status: "paid",
            amount_paid: 1100,
            currency: "usd",
            invoice: invoice.id,
            payment: { type: "payment_intent", payment_intent: "pi_renewal" },
          },
        ],
      });
    }
    if (url.pathname === "/v1/invoices/in_renewal") {
      return Response.json(invoice);
    }
    if (!fallback) {
      throw new Error("Stripe fixture is missing.");
    }
    return fallback(input, init);
  });
  const event = JSON.stringify({
    id: "evt_renewaldispute",
    type: "charge.dispute.created",
    created: 1_800_000_000,
    livemode: false,
    data: { object: { id: dispute.id, object: "dispute" } },
  });
  const key = createHash("sha256")
    .update(JSON.stringify(["acct_fixture", false, "subscription", "sub_renewal"]))
    .digest("hex");
  await commitDocument(
    "stripe_billing_record",
    key,
    {
      recordKey: key,
      published: false,
      data: {
        owner: "shopper",
        stripeSubscriptionId: "sub_renewal",
        stripeCustomerId: "cus_renewal",
      },
    },
    { ctx: context },
  );

  stripe.settings.account = "acct_foreign";
  expect((await webhook(event)).status).toBe(204);
  stripe.settings.account = "acct_fixture";
  invoice.customer = "cus_foreign";
  expect((await webhook(event)).status).toBe(204);
  invoice.customer = "cus_renewal";
  morePayments = true;
  expect((await webhook(event)).status).toBe(204);
  morePayments = false;
  invoice.billing_reason = "subscription_update";
  expect((await webhook(event)).status).toBe(204);
  await runEventDispatch();
  expect(send).not.toHaveBeenCalled();

  invoice.billing_reason = "subscription_cycle";
  expect((await webhook(event)).status).toBe(204);
  expect((await webhook(event)).status).toBe(204);
  await runEventDispatch();
  expect(renewalDisputeRecipients).toHaveBeenCalledExactlyOnceWith({
    stripeAccountId: "acct_fixture",
    livemode: false,
    subscriptionId: "sub_renewal",
    invoiceId: "in_renewal",
  });
  expect(disputeRecipients).not.toHaveBeenCalled();
  expect(paymentQueries).toHaveLength(5);
  expect(
    paymentQueries.map((query) => [
      query.get("payment[payment_intent]"),
      query.get("payment[type]"),
      query.get("status"),
    ]),
  ).toEqual(Array.from({ length: 5 }, () => ["pi_renewal", "payment_intent", "paid"]));

  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      to: "billing@example.test",
      text: expect.stringContaining("Stripe invoice in_renewal for subscription sub_renewal."),
    }),
  );
  const storage = await getStorage();
  const { items } = await storage.queryDocuments({
    collections: [stripeOrderDisputeCollection.name],
  });
  expect(items).toHaveLength(1);
  expect(items[0]?.doc).toMatchObject({
    invoiceId: "in_renewal",
    subscriptionId: "sub_renewal",
    published: false,
  });
  expect(items[0]?.doc.orderId).toBeUndefined();
}, 20_000);

it("attributes the first subscription payment before billing reconciliation using the stored signup", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stripe = stripeFixture();
  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  signupDisputeRecipients.mockReturnValue(["signup-alerts@example.test"]);
  const fallback = stripe.fetchStripe.getMockImplementation();
  const signupId = randomUUID();
  const subscription = {
    id: "sub_signup",
    livemode: false,
    customer: "cus_signup",
    metadata: { tancommerceSignup: signupId },
    items: { has_more: false, data: [{ price: { id: "price_signup" } }] },
  };
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/v1/disputes/du_signup") {
      return Response.json({
        id: "du_signup",
        object: "dispute",
        status: "needs_response",
        livemode: false,
        payment_intent: "pi_signup",
        amount: 1100,
        currency: "usd",
        evidence_details: { due_by: 1_900_000_000 },
      });
    }
    if (url.pathname === "/v1/invoice_payments") {
      return Response.json({
        has_more: false,
        data: [
          {
            object: "invoice_payment",
            livemode: false,
            status: "paid",
            amount_paid: 1100,
            currency: "usd",
            invoice: "in_signup",
            payment: { type: "payment_intent", payment_intent: "pi_signup" },
          },
        ],
      });
    }
    if (url.pathname === "/v1/invoices/in_signup") {
      return Response.json({
        id: "in_signup",
        livemode: false,
        billing_reason: "subscription_create",
        status: "paid",
        currency: "usd",
        customer: "cus_signup",
        parent: { subscription_details: { subscription: "sub_signup" } },
      });
    }
    if (url.pathname === "/v1/subscriptions/sub_signup") {
      return Response.json(subscription);
    }
    if (!fallback) {
      throw new Error("Stripe fixture is missing.");
    }
    return fallback(input, init);
  });
  const event = JSON.stringify({
    id: "evt_signupdispute",
    type: "charge.dispute.created",
    created: 1_800_000_000,
    livemode: false,
    data: { object: { id: "du_signup", object: "dispute" } },
  });
  expect((await webhook(event)).status).toBe(204);

  const key = createHash("sha256")
    .update(JSON.stringify(["acct_fixture", false, "signup", signupId]))
    .digest("hex");
  await commitDocument(
    "stripe_billing_record",
    key,
    {
      recordKey: key,
      published: false,
      data: {
        owner: "shopper",
        customerId: "cus_signup",
        priceId: "price_signup",
        email: "shopper@example.test",
        startedAt: Date.now(),
        successUrl: "https://example.test/account/subscription",
        cancelUrl: "https://example.test/account/subscription",
      },
    },
    { ctx: context },
  );
  subscription.items.data[0].price.id = "price_wrong";
  expect((await webhook(event)).status).toBe(204);
  subscription.items.data[0].price.id = "price_signup";
  subscription.customer = "cus_wrong";
  expect((await webhook(event)).status).toBe(204);
  await runEventDispatch();
  expect(send).not.toHaveBeenCalled();

  subscription.customer = "cus_signup";
  expect((await webhook(event)).status).toBe(204);
  expect((await webhook(event)).status).toBe(204);
  await runEventDispatch();
  expect(renewalDisputeRecipients).not.toHaveBeenCalled();
  expect(disputeRecipients).not.toHaveBeenCalled();
  expect(signupDisputeRecipients).toHaveBeenCalledExactlyOnceWith({
    stripeAccountId: "acct_fixture",
    livemode: false,
    subscriptionId: "sub_signup",
    invoiceId: "in_signup",
  });
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      to: "signup-alerts@example.test",
      subject: "Stripe dispute on subscription signup",
    }),
  );
  const storage = await getStorage();
  const { items } = await storage.queryDocuments({
    collections: [stripeOrderDisputeCollection.name],
  });
  expect(items).toHaveLength(1);
  expect(items[0]?.doc).toMatchObject({
    invoiceKind: "signup",
    invoiceId: "in_signup",
    subscriptionId: "sub_signup",
    published: false,
  });
  expect(items[0]?.doc.orderId).toBeUndefined();
}, 20_000);

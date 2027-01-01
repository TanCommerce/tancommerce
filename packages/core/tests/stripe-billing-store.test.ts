import { createHash, randomUUID } from "node:crypto";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import Stripe from "stripe";
import { z } from "zod";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setMailAdapter } from "../src/mail.ts";
import {
  stripeBillingRecordCollection,
  subscriptionRenewalReminderCollection,
} from "../src/collections/index.ts";
import {
  createStorefrontStripeBilling,
  createStripeBillingReconciler,
  startStorefrontStripeSubscription,
} from "../src/stripe-billing-store.ts";
import { handleStripeSubscriptionWebhook } from "../src/stripe-subscriptions.ts";
import { context, op, staff } from "./checkout-fixture.ts";

afterEach(() => {
  setMailAdapter(null);
  vi.unstubAllGlobals();
});

it("persists trial signup, failed renewal and paid recovery in private CMS records", async () => {
  const requestId = randomUUID();
  const scope = { account: "acct_fixture", livemode: false };
  const secret = "whsec_billing_store_fixture";
  const subscription = {
    id: "sub_fixture",
    livemode: false,
    customer: "cus_fixture",
    collection_method: "charge_automatically",
    metadata: { tancommerceSignup: requestId, tancommercePause: "" },
    pause_collection: null as {
      behavior: "void" | "keep_as_draft";
      resumes_at: number | null;
    } | null,
    items: {
      has_more: false,
      data: [
        {
          price: {
            id: "price_fixture",
            recurring: { interval: "year", interval_count: 1 },
          },
          current_period_end: 1_800_100_000,
        },
      ],
    },
    trial_end: 1_800_000_000,
    cancel_at: null as number | null,
    status: "trialing",
    cancel_at_period_end: false,
  };
  const invoice = {
    id: "in_fixture",
    livemode: false,
    customer: "cus_fixture",
    parent: { subscription_details: { subscription: subscription.id } },
    status: "open",
    billing_reason: "subscription_cycle",
    currency: "usd",
    amount_due: 1100,
    amount_paid: 0,
    hosted_invoice_url: "https://invoice.stripe.com/i/fixture",
  };
  const refund = {
    id: "re_fixture",
    payment_intent: "pi_fixture",
    currency: "usd",
    amount: 300,
    status: "succeeded",
  };
  const invoicePayment = {
    id: "inpay_fixture",
    invoice: "in_fixture",
    amount_paid: 1100,
    currency: "usd",
    status: "paid",
    livemode: false,
    payment: { type: "payment_intent", payment_intent: "pi_fixture" },
  };
  const additionalSubscriptions: Array<typeof subscription> = [];
  let ambiguousPayment = false;
  let incompleteInvoicePayments = false;
  let invoiceReads = 0;
  let includeHostedInvoice = true;
  const invoiceListRequests: Array<URLSearchParams> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (request, init) => {
    const { pathname: path, searchParams } = new URL(String(request));
    if (path === "/v1/refunds/re_fixture") {
      return Response.json(refund);
    }
    if (path === "/v1/refunds") {
      return Response.json({
        data: [refund, { ...refund, id: "re_pending", status: "pending" }],
        has_more: false,
      });
    }
    if (path === "/v1/invoice_payments") {
      return Response.json({
        data: [invoicePayment],
        has_more: ambiguousPayment || (incompleteInvoicePayments && searchParams.has("invoice")),
      });
    }
    if (path === "/v1/account") {
      return Response.json({ id: scope.account });
    }
    if (path === "/v1/subscriptions") {
      const after = searchParams.get("starting_after");
      const data = [
        { ...subscription, id: "sub_unrelated" },
        { ...subscription, id: "sub_wrong_binding", customer: "cus_unrelated" },
        subscription,
        ...additionalSubscriptions,
      ];
      const start = after === null ? 0 : data.findIndex(({ id }) => id === after) + 1;
      const pageSize = 20;
      return Response.json({
        data: data.slice(start, start + pageSize),
        has_more: data.length > start + pageSize,
      });
    }
    if (path.startsWith("/v1/subscriptions/")) {
      if (init?.method === "DELETE") {
        subscription.status = "canceled";
      }

      if (init?.method === "POST") {
        const body = new URLSearchParams(String(init.body));
        if (body.has("metadata[tancommerceStaffEndIntent]")) {
          Object.assign(subscription.metadata, {
            tancommerceStaffEndIntent: body.get("metadata[tancommerceStaffEndIntent]"),
          });
        } else if (body.has("cancel_at_period_end")) {
          subscription.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
          Object.assign(subscription.metadata, {
            tancommerceStaffCancellation: body.get("metadata[tancommerceStaffCancellation]"),
          });
        } else {
          Object.assign(subscription.metadata, {
            tancommerceStaffCollection: body.get("metadata[tancommerceStaffCollection]"),
          });
          subscription.metadata.tancommercePause = body.get("metadata[tancommercePause]") ?? "";
          const resumeAt = body.get("pause_collection[resumes_at]");
          subscription.pause_collection = body.has("pause_collection[behavior]")
            ? { behavior: "void", resumes_at: resumeAt ? Number(resumeAt) : null }
            : null;
        }
      }
      return Response.json(subscription);
    }
    if (path === "/v1/invoices") {
      invoiceListRequests.push(searchParams);
      const after = searchParams.get("starting_after");
      const current = {
        ...invoice,
        hosted_invoice_url: includeHostedInvoice ? invoice.hosted_invoice_url : null,
        number: "INV-NEW",
        total: 1100,
        created: 1_800_000_000,
      };
      return Response.json({
        data: after
          ? [{ ...current, id: "in_older", number: "INV-OLD" }]
          : [current, { ...current, id: "in_draft", status: "draft", number: null }],
        has_more: !after,
      });
    }
    if (path === "/v1/invoices/in_draft" || path === "/v1/invoices/in_foreign") {
      const id = path.split("/").at(-1);
      return Response.json({
        ...invoice,
        id,
        customer: id === "in_foreign" ? "cus_other" : subscription.customer,
      });
    }
    if (path.startsWith("/v1/invoices/")) {
      invoiceReads += 1;
      return Response.json({
        ...invoice,
        hosted_invoice_url: `${invoice.hosted_invoice_url}-${invoiceReads}`,
      });
    }
    if (path === "/v1/checkout/sessions") {
      return Response.json({
        id: "cs_test_fixture",
        url: "https://checkout.stripe.com/c/pay/fixture",
      });
    }
    return Response.json({}, { status: 404 });
  });
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  const options = {
    stripe,
    webhookSecret: secret,
    livemode: false,
    reconcile: createStripeBillingReconciler(stripe, scope, undefined, { yearly: [30, 7] }),
  };
  const signup = {
    requestId,
    owner: "shopper",
    customerId: subscription.customer,
    billingCountrySnapshot: "GB",
    priceId: "price_fixture",
    trialDays: 14,
    email: "billing@example.test",
    successUrl: "https://store.example.test/account/subscription",
    cancelUrl: "https://store.example.test/account/subscription",
  };
  await expect(
    startStorefrontStripeSubscription(stripe, scope, { ...signup, trialDays: 0 }),
  ).rejects.toThrow();
  const checkout = await startStorefrontStripeSubscription(stripe, scope, signup);
  expect(checkout.id).toBe("cs_test_fixture");
  const form = new URLSearchParams(String(fetch.mock.calls[0]?.[1]?.body));
  expect(form.get("subscription_data[metadata][tancommerceSignup]")).toBe(requestId);
  expect(form.get("subscription_data[trial_period_days]")).toBe("14");
  expect(form.get("payment_method_collection")).toBe("always");
  await expect(
    startStorefrontStripeSubscription(stripe, scope, { ...signup, trialDays: 30 }),
  ).rejects.toThrow("Subscription signup could not be reused");
  await expect(
    startStorefrontStripeSubscription(stripe, scope, { ...signup, owner: "other" }),
  ).rejects.toThrow();
  await expect(
    startStorefrontStripeSubscription(stripe, scope, { ...signup, billingCountrySnapshot: "UK" }),
  ).rejects.toThrow("Subscription signup could not be reused");
  expect(fetch).toHaveBeenCalledTimes(1);

  const deliver = (type: string, object: string, id: string) => {
    const payload = JSON.stringify({ type, livemode: false, data: { object: { object, id } } });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    return handleStripeSubscriptionWebhook(
      new Request("https://store.example.test/api/stripe/billing", {
        method: "POST",
        headers: { "stripe-signature": signature },
        body: payload,
      }),
      options,
    );
  };
  const storage = await getStorage();
  const savedReminderSettings = await op("tancommerceSaveStripeSubscriptionReminderSettings", {
    token: staff,
    method: "POST",
    input: { policy: { yearly: [10] }, expectedVersion: "0" },
  });
  expect(savedReminderSettings.status).toBe(200);
  const record = async (kind: string, id: string) => {
    const digest = createHash("sha256")
      .update(JSON.stringify([scope.account, scope.livemode, kind, id]))
      .digest("hex");
    return (await storage.getDocument(stripeBillingRecordCollection.name, digest))?.doc;
  };

  expect(
    (await deliver("customer.subscription.created", "subscription", subscription.id)).status,
  ).toBe(204);
  expect(await record("subscription", subscription.id)).toMatchObject({
    published: false,
    data: { owner: "shopper", status: "trialing" },
  });
  expect(await record("signup", requestId)).toMatchObject({
    published: false,
    data: { billingCountrySnapshot: "GB" },
  });
  expect(
    (
      await storage.queryDocuments({
        collections: [subscriptionRenewalReminderCollection.name],
        where: [{ field: "stripeSubscriptionId", value: subscription.id, scalar: true }],
        limit: 5,
      })
    ).items,
  ).toMatchObject([{ doc: { leadDays: 10, sequence: 1, status: "queued" } }]);
  expect(
    (await deliver("customer.subscription.created", "subscription", subscription.id)).status,
  ).toBe(204);
  expect(
    (
      await storage.queryDocuments({
        collections: [subscriptionRenewalReminderCollection.name],
        where: [{ field: "stripeSubscriptionId", value: subscription.id, scalar: true }],
        limit: 5,
      })
    ).items,
  ).toHaveLength(1);

  vi.stubGlobal("fetch", fetch);
  const billing = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    priceId: signup.priceId,
    webhookSecret: secret,
  });
  const history = { owner: signup.owner, customerId: signup.customerId, signupId: requestId };
  await expect(billing.listShopperInvoices(history)).resolves.toMatchObject({
    invoices: [{ number: "INV-NEW" }],
    nextCursor: "in_draft",
    hasMore: true,
  });
  await expect(
    billing.listShopperInvoices({ ...history, after: "in_draft" }),
  ).resolves.toMatchObject({
    invoices: [{ number: "INV-OLD" }],
    hasMore: false,
  });
  await expect(
    billing.listShopperInvoices({ ...history, after: "in_foreign" }),
  ).resolves.toBeNull();
  await expect(
    billing.listShopperInvoices({ ...history, owner: "other", after: "in_draft" }),
  ).resolves.toBeNull();
  await expect(
    billing.listShopperInvoices({ ...history, after: "not-an-invoice" }),
  ).resolves.toBeNull();
  expect(invoiceListRequests.map((params) => Object.fromEntries(params))).toEqual([
    { customer: subscription.customer, subscription: subscription.id, limit: "12" },
    {
      customer: subscription.customer,
      subscription: subscription.id,
      limit: "12",
      starting_after: "in_draft",
    },
  ]);

  await expect(billing.details("other", requestId)).resolves.toBeNull();
  await expect(billing.details(signup.owner, requestId)).resolves.toMatchObject({
    status: "trialing",
    trialEnd: subscription.trial_end,
    periodEnd: 1_800_100_000,
    cancelAtPeriodEnd: false,
  });

  await expect(billing.listStaffSubscriptions({ status: "trialing" })).resolves.toEqual({
    items: [
      {
        signupId: requestId,
        status: "trialing",
        collectionPaused: false,
        cancelAtPeriodEnd: false,
        canScheduleCancellation: true,
        canCancelImmediately: false,
        canChangeCollection: true,
        canRequestCoolingOffNotice: false,
        plan: "price_fixture",
      },
    ],
    nextCursor: null,
    livemode: false,
  });
  await expect(
    billing.listStaffSubscriptions({ status: "trialing", cursor: requestId }),
  ).resolves.toMatchObject({ items: [], nextCursor: null });
  const listRequests = fetch.mock.calls
    .map(([url]) => new URL(String(url)))
    .filter(({ pathname }) => pathname === "/v1/subscriptions");
  expect(listRequests.map(({ searchParams }) => searchParams.get("status"))).toEqual([
    "trialing",
    "trialing",
  ]);
  expect(listRequests.at(-1)?.searchParams.get("starting_after")).toBe(subscription.id);
  await expect(
    billing.listStaffSubscriptions({ cursor: "00000000-0000-4000-8000-000000000000" }),
  ).rejects.toThrow("Unknown subscription page cursor");

  const savedSignup = await record("signup", requestId);
  const signupData = z.record(z.string(), z.unknown()).parse(savedSignup?.data);
  for (let index = 0; index < 25; index += 1) {
    const signupId = randomUUID();
    const subscriptionId = `sub_staff${index}`;
    const recordKey = createHash("sha256")
      .update(JSON.stringify([scope.account, scope.livemode, "signup", signupId]))
      .digest("hex");
    await commitDocument(
      stripeBillingRecordCollection.name,
      recordKey,
      {
        published: false,
        recordKey,
        data: { ...signupData, subscriptionId },
      },
      { ctx: context },
    );
    additionalSubscriptions.push({
      ...subscription,
      id: subscriptionId,
      metadata: { ...subscription.metadata, tancommerceSignup: signupId },
    });
  }
  const first = await billing.listStaffSubscriptions({ status: "trialing" });
  expect(first.items).toHaveLength(25);
  expect(first.nextCursor).toBe(additionalSubscriptions[23]?.metadata.tancommerceSignup);
  const second = await billing.listStaffSubscriptions({
    status: "trialing",
    cursor: first.nextCursor ?? undefined,
  });
  expect(second.items.map(({ signupId }) => signupId)).toEqual([
    additionalSubscriptions[24]?.metadata.tancommerceSignup,
  ]);
  expect(second.nextCursor).toBeNull();

  const staffInput = { actor: "staff-fixture", signupId: requestId, requestId: randomUUID() };
  await expect(billing.setStaffCancellation({ ...staffInput, cancel: true })).resolves.toBe(true);
  expect(subscription.cancel_at_period_end).toBe(true);
  expect(subscription.metadata).toMatchObject({
    tancommerceStaffCancellation: JSON.stringify({
      actor: createHash("sha256").update(staffInput.actor).digest("hex"),
      requestId: staffInput.requestId,
      action: "schedule-cancel",
    }),
  });
  await expect(
    billing.setStaffCancellation({ ...staffInput, requestId: randomUUID(), cancel: false }),
  ).resolves.toBe(true);
  expect(subscription.cancel_at_period_end).toBe(false);

  subscription.cancel_at_period_end = true;
  subscription.cancel_at = 1_800_100_000;
  expect(
    (await deliver("customer.subscription.updated", "subscription", subscription.id)).status,
  ).toBe(204);
  await expect(billing.details(signup.owner, requestId)).resolves.toMatchObject({
    status: "trialing",
    cancelAt: subscription.cancel_at,
    cancelAtPeriodEnd: true,
  });
  await expect(billing.status(signup.owner, requestId)).resolves.toBe("trialing");

  subscription.status = "past_due";
  expect((await deliver("invoice.payment_failed", "invoice", invoice.id)).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { status: "open" } });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "billing@example.test",
      text: expect.stringContaining("https://invoice.stripe.com/i/fixture-2"),
    }),
  );

  subscription.status = "active";
  invoice.status = "paid";
  invoice.amount_paid = 1100;
  expect((await deliver("invoice.paid", "invoice", invoice.id)).status).toBe(204);
  expect((await deliver("invoice.payment_failed", "invoice", invoice.id)).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({
    data: { status: "paid", amountPaid: 1100 },
  });
  expect(await record("subscription", subscription.id)).toMatchObject({
    data: { status: "active" },
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: "billing@example.test",
      subject: "Your subscription has renewed",
      idempotencyKey: "tancommerce-subscription-renewal-in_fixture",
    }),
  );
  expect((await deliver("invoice.paid", "invoice", invoice.id)).status).toBe(204);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      idempotencyKey: "tancommerce-subscription-renewal-in_fixture",
    }),
  );

  invoice.id = "in_signup";
  invoice.amount_paid = 0;
  invoice.billing_reason = "subscription_create";
  expect((await deliver("invoice.paid", "invoice", invoice.id)).status).toBe(204);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: "billing@example.test",
      subject: "Your subscription has started",
      idempotencyKey: "tancommerce-subscription-signup-in_signup",
    }),
  );

  invoice.id = "in_zero";
  invoice.billing_reason = "subscription_cycle";
  expect((await deliver("invoice.paid", "invoice", invoice.id)).status).toBe(204);
  expect(send).toHaveBeenCalledTimes(4);

  const pauseBilling = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    priceId: signup.priceId,
    webhookSecret: secret,
    allowSelfServicePause: true,
  });
  const change = (paused: boolean, owner = signup.owner, customer = signup.customerId) =>
    pauseBilling.setCollectionPaused(owner, requestId, customer, paused);
  subscription.cancel_at_period_end = false;
  subscription.cancel_at = null;
  const staffPause = (paused: boolean) =>
    billing.setStaffCollectionPaused({ ...staffInput, requestId: randomUUID(), paused });
  await expect(staffPause(true)).resolves.toBe("updated");
  expect(subscription.metadata).toMatchObject({ tancommercePause: `staff:${requestId}` });
  await expect(change(false)).resolves.toBe("unavailable");
  await expect(staffPause(false)).resolves.toBe("updated");
  expect(subscription.pause_collection).toBeNull();
  expect(subscription.metadata).toMatchObject({
    tancommerceStaffCollection: expect.stringContaining('"action":"resume"'),
  });
  subscription.pause_collection = { behavior: "keep_as_draft", resumes_at: null };
  await expect(staffPause(false)).resolves.toBe("unavailable");
  expect(subscription.pause_collection.behavior).toBe("keep_as_draft");
  subscription.pause_collection = null;
  subscription.cancel_at_period_end = true;
  await expect(staffPause(true)).resolves.toBe("unavailable");
  const previousWrites = fetch.mock.calls.length;
  const writes = () =>
    fetch.mock.calls
      .slice(previousWrites)
      .filter(
        ([request, init]) =>
          new URL(String(request)).pathname.startsWith("/v1/subscriptions/") &&
          init?.method === "POST",
      );
  await expect(
    billing.setCollectionPaused(signup.owner, requestId, signup.customerId, true),
  ).resolves.toBe("forbidden");
  await expect(change(true, "other")).resolves.toBe("forbidden");
  await expect(change(true, signup.owner, "cus_other")).resolves.toBe("forbidden");
  await expect(change(true)).resolves.toBe("unavailable");
  expect(writes()).toHaveLength(0);

  subscription.cancel_at_period_end = false;
  subscription.cancel_at = null;
  subscription.pause_collection = { behavior: "keep_as_draft", resumes_at: null };
  await expect(change(false)).resolves.toBe("unavailable");
  expect(writes()).toHaveLength(0);
  subscription.pause_collection = null;

  await expect(change(true)).resolves.toBe("updated");
  await expect(change(true)).resolves.toBe("updated");
  expect(writes()).toHaveLength(1);
  const pause = new URLSearchParams(String(writes()[0]?.[1]?.body));
  expect(pause.get("pause_collection[behavior]")).toBe("void");
  expect(pause.get("metadata[tancommercePause]")).toBe(requestId);
  await expect(pauseBilling.details(signup.owner, requestId)).resolves.toMatchObject({
    status: "active",
    collectionPaused: true,
    selfServicePaused: true,
  });
  await expect(change(false)).resolves.toBe("updated");
  expect(writes()).toHaveLength(2);
  const resume = new URLSearchParams(String(writes()[1]?.[1]?.body));
  expect(resume.get("pause_collection")).toBe("");
  await expect(pauseBilling.details(signup.owner, requestId)).resolves.toMatchObject({
    status: "active",
    collectionPaused: false,
    selfServicePaused: false,
  });

  const resumesAt = Math.floor(Date.now() / 1000) + 86_400;
  const schedule = (timestamp: number) =>
    pauseBilling.setCollectionPaused(signup.owner, requestId, signup.customerId, true, timestamp);
  await expect(schedule(resumesAt - 172_800)).resolves.toBe("invalid-date");
  await expect(schedule(resumesAt)).resolves.toBe("updated");
  await expect(schedule(resumesAt)).resolves.toBe("updated");
  await expect(schedule(resumesAt + 1)).resolves.toBe("unavailable");
  expect(writes()).toHaveLength(3);
  await expect(pauseBilling.details(signup.owner, requestId)).resolves.toMatchObject({
    collectionPaused: true,
    selfServicePaused: true,
    collectionResumesAt: resumesAt,
  });
  subscription.pause_collection = { behavior: "void", resumes_at: resumesAt + 1 };
  await expect(change(false)).resolves.toBe("unavailable");
  subscription.pause_collection = { behavior: "void", resumes_at: resumesAt };
  await expect(change(false)).resolves.toBe("updated");
  expect(writes()).toHaveLength(4);

  await expect(schedule(resumesAt)).resolves.toBe("updated");
  subscription.pause_collection = null;
  const clock = vi.spyOn(Date, "now").mockReturnValue((resumesAt + 1) * 1000);
  try {
    await expect(pauseBilling.details(signup.owner, requestId)).resolves.toMatchObject({
      collectionPaused: false,
      selfServicePaused: false,
      collectionResumesAt: undefined,
    });
  } finally {
    clock.mockRestore();
  }
  invoice.id = "in_fixture";
  invoice.amount_paid = 1100;
  invoice.status = "paid";
  invoice.billing_reason = "subscription_cycle";
  async function refundEvent(type: "refund.created" | "refund.updated") {
    const payload = JSON.stringify({
      type,
      livemode: false,
      data: { object: { object: "refund", id: refund.id } },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    return billing.webhook(
      new Request("https://store.example.test/api/stripe/billing", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": signature },
      }),
    );
  }
  refund.status = "pending";
  expect((await refundEvent("refund.created")).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { amountRefunded: 0 } });
  refund.status = "succeeded";
  expect((await refundEvent("refund.updated")).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { amountRefunded: 300 } });
  expect(send).toHaveBeenCalledTimes(4);
  await deliver("invoice.paid", "invoice", invoice.id);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { amountRefunded: 300 } });

  incompleteInvoicePayments = true;
  refund.amount = 450;
  expect((await refundEvent("refund.updated")).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { amountRefunded: 300 } });
  incompleteInvoicePayments = false;

  ambiguousPayment = true;
  refund.amount = 500;
  expect((await refundEvent("refund.updated")).status).toBe(204);
  expect(await record("invoice", invoice.id)).toMatchObject({ data: { amountRefunded: 300 } });
  includeHostedInvoice = false;
  await expect(billing.listStaffInvoices({ signupId: requestId })).resolves.toEqual({
    invoices: [
      {
        number: "INV-NEW",
        createdAt: 1_800_000_000,
        status: "paid",
        amount: 1100,
        amountRefunded: 300,
        currency: "USD",
      },
    ],
    nextCursor: "in_draft",
    hasMore: true,
  });
  await expect(billing.listShopperInvoices(history)).resolves.toMatchObject({ invoices: [] });
  await expect(
    billing.listStaffInvoices({ signupId: requestId, after: "in_foreign" }),
  ).resolves.toBeNull();
  await expect(billing.listStaffInvoices({ signupId: randomUUID() })).resolves.toBeNull();
  const end = { actor: staffInput.actor, signupId: requestId, requestId: randomUUID() };
  await expect(billing.cancelStaffSubscriptionImmediately(end)).resolves.toBe(false);
  const immediateBilling = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    priceId: signup.priceId,
    webhookSecret: secret,
    allowStaffImmediateCancellation: true,
  });
  await expect(immediateBilling.cancelStaffSubscriptionImmediately(end)).resolves.toBe(true);
  await expect(immediateBilling.cancelStaffSubscriptionImmediately(end)).resolves.toBe(true);
  expect(await record("subscription", subscription.id)).toMatchObject({
    data: { status: "canceled" },
  });
  const deletes = fetch.mock.calls.filter(([, init]) => init?.method === "DELETE");
  expect(deletes).toHaveLength(1);
  expect(new URL(String(deletes[0]?.[0])).searchParams.get("invoice_now")).toBe("false");
  expect(new URL(String(deletes[0]?.[0])).searchParams.get("prorate")).toBe("false");
});

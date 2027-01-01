import Stripe from "stripe";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-fixture.ts";
import { getCheckoutStorage } from "../src/checkout-store.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { subscriptionRenewalReminderCollection } from "../src/collections/index.ts";
import {
  processDueStripeSubscriptionReminders,
  queueManualStripeCoolingOffNotice,
  syncStripeSubscriptionReminderSchedule,
} from "../src/stripe-subscription-reminders.ts";

it("queues one private manual UK notice per upcoming renewal with stable request retries", async () => {
  const now = 1_800_000_000_000;
  const scope = { account: "acct_manual_cooling_off", livemode: false };
  const input = {
    scope,
    subscriptionId: "sub_manualcoolingoff",
    customerId: "cus_manualcoolingoff",
    signupId: "0ef9274b-55d8-4c3b-809e-13faf7417047",
    email: "shopper@example.test",
    billingCountrySnapshot: "GB",
    renewalAt: now / 1000 + 30 * 86_400,
    requestId: "0ef9274b-55d8-4c3b-809e-13faf7417048",
    requestedBy: "staff-user-1",
    now,
  };
  await expect(
    queueManualStripeCoolingOffNotice({ ...input, billingCountrySnapshot: "US" }),
  ).resolves.toEqual({ status: "unsupported", reason: "billing_country_unverified" });

  const first = await queueManualStripeCoolingOffNotice(input);
  const retry = await queueManualStripeCoolingOffNotice(input);
  const secondClick = await queueManualStripeCoolingOffNotice({
    ...input,
    requestId: "0ef9274b-55d8-4c3b-809e-13faf7417049",
  });
  expect(first).toMatchObject({ status: "queued", reused: false });
  expect(retry).toMatchObject({ status: "queued", reused: true });
  expect(secondClick).toMatchObject({ status: "queued", reused: true });
  if (first.status !== "queued" || secondClick.status !== "queued") {
    throw new Error("Manual UK notice did not remain queued.");
  }
  expect(secondClick.reminderId).toBe(first.reminderId);
  const rows = await (
    await getCheckoutStorage()
  ).queryDocuments({
    collections: [subscriptionRenewalReminderCollection.name],
    where: [{ field: "stripeSubscriptionId", value: input.subscriptionId, scalar: true }],
    limit: 5,
  });
  expect(rows.items).toHaveLength(1);
  expect(rows.items[0]?.doc).toMatchObject({
    status: "queued",
    manualCoolingOff: true,
    billingCountrySnapshot: "GB",
    requestedBy: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
});

it("rejects a new manual resend after the existing cooling-off deadline", async () => {
  const now = 1_800_000_000_000;
  const input = {
    scope: { account: "acct_closed_cooling_off", livemode: false },
    subscriptionId: "sub_closedcoolingoff",
    customerId: "cus_closedcoolingoff",
    signupId: "0ef9274b-55d8-4c3b-809e-13faf7417050",
    email: "shopper@example.test",
    billingCountrySnapshot: "GB",
    renewalAt: now / 1000 + 30 * 86_400,
    requestId: "0ef9274b-55d8-4c3b-809e-13faf7417051",
    requestedBy: "staff-user-1",
    now,
  };
  const queued = await queueManualStripeCoolingOffNotice(input);
  if (queued.status !== "queued") {
    throw new Error("Manual UK notice did not queue.");
  }
  const storage = await getCheckoutStorage();
  const current = await storage.getDocument(
    subscriptionRenewalReminderCollection.name,
    queued.reminderId,
  );
  if (!current) {
    throw new Error("Manual UK notice row was not stored.");
  }
  const currentRevision = current.doc._revision;
  if (typeof currentRevision !== "number") {
    throw new Error("Manual UK notice row is missing its revision.");
  }
  await commitDocument(
    subscriptionRenewalReminderCollection.name,
    queued.reminderId,
    {
      ...current.doc,
      status: "sent",
      sentAt: now - 14 * 86_400_000,
      coolingOffDeadlineAt: now - 1,
    },
    {
      ctx: systemContext("close the fixture cooling-off period"),
      expectedRevision: currentRevision,
      expectedPendingVersion: 0,
    },
  );
  await expect(
    queueManualStripeCoolingOffNotice({
      ...input,
      requestId: "0ef9274b-55d8-4c3b-809e-13faf7417052",
      now: now + 1,
    }),
  ).resolves.toEqual({ status: "unsupported", reason: "cooling_off_period_closed" });
});

afterEach(() => setMailAdapter(null));

it("persists the late UK notice deadline across a duplicate schedule and worker retry", async () => {
  const now = 1_800_000_000_000;
  const renewalSeconds = now / 1000 + 7 * 86_400;
  const scope = { account: "acct_reminder_fixture", livemode: false };
  const subscription = {
    id: "sub_reminderfixture",
    livemode: false,
    metadata: { tancommerceSignup: "0ef9274b-55d8-4c3b-809e-13faf7417041" },
    customer: "cus_reminderfixture",
    start_date: Date.UTC(2027, 0, 1) / 1000,
    collection_method: "charge_automatically",
    status: "trialing",
    trial_end: renewalSeconds + 1,
    default_payment_method: "pm_reminderfixture",
    items: {
      has_more: false,
      data: [
        {
          current_period_end: renewalSeconds,
          price: { recurring: { interval: "year", interval_count: 1 } },
        },
      ],
    },
  };
  let paymentMethodCustomer = "cus_someone_else";
  const fetch = vi.fn<typeof globalThis.fetch>(async (request) => {
    const path = new URL(String(request)).pathname;
    if (path === `/v1/subscriptions/${subscription.id}`) {
      return Response.json(subscription);
    }
    if (path === "/v1/invoices/create_preview") {
      return Response.json({
        livemode: false,
        customer: subscription.customer,
        parent: { subscription_details: { subscription: subscription.id } },
        amount_due: 1250,
        currency: "usd",
      });
    }
    if (path === "/v1/payment_methods/pm_reminderfixture") {
      return Response.json({
        id: "pm_reminderfixture",
        customer: paymentMethodCustomer,
        livemode: false,
        type: "card",
        card: { brand: "visa", last4: "4242" },
      });
    }
    return new Response("Not found", { status: 404 });
  });
  const stripe = new Stripe("sk_test_reminderfixture", {
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("mail provider unavailable"))
    .mockResolvedValue({});
  setMailAdapter({ send });

  const schedule = {
    scope,
    subscriptionId: subscription.id,
    customerId: subscription.customer,
    signupId: subscription.metadata.tancommerceSignup,
    email: "shopper@example.test",
    billingCountrySnapshot: "GB",
    recurring: { interval: "year", intervalCount: 1 },
    renewalAt: renewalSeconds,
    policy: { yearly: [30] },
  };
  await syncStripeSubscriptionReminderSchedule(schedule);
  await syncStripeSubscriptionReminderSchedule(schedule);
  const scheduled = await (
    await getCheckoutStorage()
  ).queryDocuments({
    collections: [subscriptionRenewalReminderCollection.name],
    where: [{ field: "stripeSubscriptionId", value: subscription.id, scalar: true }],
    limit: 5,
  });
  expect(scheduled.items.map(({ doc }) => doc)).toMatchObject([
    {
      status: "queued",
      billingCountrySnapshot: "GB",
      sequence: 1,
      dueAt: now - 23 * 86_400_000,
      renewalAt: renewalSeconds * 1000,
    },
  ]);
  const deliver = (at: number) =>
    processDueStripeSubscriptionReminders({
      stripe,
      scope,
      ukCoolingOffEnabled: true,
      contactEmail: "support@example.test",
      manageSubscriptionUrl: () => "https://store.example.test/account/subscription",
      now: at,
    });

  await expect(deliver(now)).resolves.toMatchObject({ sent: 0, retried: 1 });
  expect(send).not.toHaveBeenCalled();
  paymentMethodCustomer = subscription.customer;
  await expect(deliver(now + 60_000)).resolves.toMatchObject({ sent: 0, retried: 1 });
  expect(send.mock.calls[0]?.[0].subject).toContain(
    "UK cooling-off notice: cancel for a refund by",
  );
  subscription.trial_end = renewalSeconds;
  const lateDeliveryAt = now + 6 * 86_400_000;
  await expect(deliver(lateDeliveryAt)).resolves.toMatchObject({ sent: 1, retried: 0 });
  await expect(deliver(lateDeliveryAt + 120_000)).resolves.toMatchObject({ sent: 0 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    to: "shopper@example.test",
    subject: expect.stringContaining("UK cooling-off notice: cancel for a refund by"),
    idempotencyKey: expect.stringMatching(/^tancommerce-subscription-reminder-[a-f0-9]{64}$/),
  });
  expect(send.mock.calls[0]?.[0].text).toContain("$12.50");
  expect(send.mock.calls[1]?.[0].text).toContain("UK cooling-off notice");
  expect(send.mock.calls[1]?.[0].text).toContain(
    new Date(lateDeliveryAt + 14 * 86_400_000).toISOString(),
  );
  expect(send.mock.calls[1]?.[0].subject).toContain(
    "UK cooling-off notice: cancel for a refund by",
  );
  expect(send.mock.calls[1]?.[0].text).toContain("Your first subscription payment");
  expect(send.mock.calls[0]?.[0].text).toContain("visa ending in 4242");
  expect(send.mock.calls[0]?.[0].text).toContain("support@example.test");
  expect(send.mock.calls[0]?.[0].idempotencyKey).toBe(send.mock.calls[1]?.[0].idempotencyKey);

  const storage = await getCheckoutStorage();
  const reminders = await storage.queryDocuments({
    collections: [subscriptionRenewalReminderCollection.name],
    where: [{ field: "stripeSubscriptionId", value: subscription.id, scalar: true }],
    limit: 5,
  });
  expect(reminders.items).toHaveLength(1);
  expect(reminders.items[0]?.doc).toMatchObject({
    published: false,
    status: "sent",
    attempts: 3,
    billingCountrySnapshot: "GB",
    coolingOffDeadlineAt: lateDeliveryAt + 14 * 86_400_000,
  });
});

it("cancels due work when Stripe reports a changed period or manual collection", async () => {
  const now = 1_800_000_000_000;
  const renewalSeconds = now / 1000 + 7 * 86_400;
  const scope = { account: "acct_reminder_recheck", livemode: false };
  const fixtures: Record<
    string,
    {
      signupId: string;
      customer: string;
      collectionMethod: string;
      currentPeriodEnd: number;
      cancelAtPeriodEnd?: boolean;
    }
  > = {
    sub_staleperiod: {
      signupId: "0ef9274b-55d8-4c3b-809e-13faf7417041",
      customer: "cus_staleperiod",
      collectionMethod: "charge_automatically",
      currentPeriodEnd: renewalSeconds + 1,
    },
    sub_manualrenewal: {
      signupId: "0ef9274b-55d8-4c3b-809e-13faf7417042",
      customer: "cus_manualrenewal",
      collectionMethod: "send_invoice",
      currentPeriodEnd: renewalSeconds,
    },
    sub_disabled: {
      signupId: "0ef9274b-55d8-4c3b-809e-13faf7417043",
      customer: "cus_disabled",
      collectionMethod: "charge_automatically",
      currentPeriodEnd: renewalSeconds,
    },
    sub_cancelled: {
      signupId: "0ef9274b-55d8-4c3b-809e-13faf7417044",
      customer: "cus_cancelled",
      collectionMethod: "charge_automatically",
      currentPeriodEnd: renewalSeconds,
      cancelAtPeriodEnd: true,
    },
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (request) => {
    const path = new URL(String(request)).pathname;
    const subscriptionId = path.split("/").at(-1) ?? "";
    const fixture = fixtures[subscriptionId];
    if (path.startsWith("/v1/subscriptions/")) {
      if (!fixture) {
        return new Response("Not found", { status: 404 });
      }
      return Response.json({
        id: subscriptionId,
        livemode: false,
        metadata: { tancommerceSignup: fixture.signupId },
        customer: fixture.customer,
        collection_method: fixture.collectionMethod,
        status: "active",
        cancel_at_period_end: fixture.cancelAtPeriodEnd ?? false,
        items: {
          has_more: false,
          data: [
            {
              current_period_end: fixture.currentPeriodEnd,
            },
          ],
        },
      });
    }
    return new Response("Unexpected request", { status: 404 });
  });
  const stripe = new Stripe("sk_test_reminderfixture", {
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  const send = vi.fn(async (_message: MailMessage) => ({}));
  setMailAdapter({ send });
  for (const [subscriptionId, fixture] of Object.entries(fixtures)) {
    await syncStripeSubscriptionReminderSchedule({
      scope,
      subscriptionId,
      customerId: fixture.customer,
      signupId: fixture.signupId,
      email: "shopper@example.test",
      recurring: { interval: "year", intervalCount: 1 },
      renewalAt: renewalSeconds,
      policy: { yearly: [7] },
    });
  }
  await syncStripeSubscriptionReminderSchedule({
    scope,
    subscriptionId: "sub_disabled",
    customerId: fixtures.sub_disabled.customer,
    signupId: fixtures.sub_disabled.signupId,
    email: "shopper@example.test",
    recurring: { interval: "year", intervalCount: 1 },
    renewalAt: renewalSeconds,
    policy: {},
  });
  await expect(
    processDueStripeSubscriptionReminders({
      stripe,
      scope,
      contactEmail: "support@example.test",
      manageSubscriptionUrl: () => "https://store.example.test/account/subscription",
      now,
    }),
  ).resolves.toMatchObject({ sent: 0, skipped: 3 });
  expect(send).not.toHaveBeenCalled();
  const disabled = await (
    await getCheckoutStorage()
  ).queryDocuments({
    collections: [subscriptionRenewalReminderCollection.name],
    where: [{ field: "stripeSubscriptionId", value: "sub_disabled", scalar: true }],
    limit: 2,
  });
  expect(disabled.items).toHaveLength(1);
  expect(disabled.items[0]?.doc.status).toBe("cancelled");
});

it("states a recurring increase only when prior and preview Stripe lines match", async () => {
  const now = Date.now();
  const renewalSeconds = Math.floor(now / 1000) + 5 * 86_400;
  const scope = { account: "acct_reminder_price_increase", livemode: false };
  const subscription = {
    id: "sub_priceincrease",
    livemode: false,
    metadata: { tancommerceSignup: "0ef9274b-55d8-4c3b-809e-13faf7417050" },
    customer: "cus_priceincrease",
    collection_method: "charge_automatically",
    status: "active",
    latest_invoice: "in_paid_cycle",
    default_payment_method: "pm_priceincrease",
    items: {
      has_more: false,
      data: [{ id: "si_priceincrease", current_period_end: renewalSeconds }],
    },
  };
  const line = (subtotal: number, discountAmount = 0) => ({
    currency: "usd",
    subtotal,
    discount_amounts: discountAmount
      ? [{ amount: discountAmount, discount: "di_priceincrease" }]
      : [],
    pretax_credit_amounts: discountAmount
      ? [{ amount: discountAmount, discount: "di_priceincrease", type: "discount" }]
      : [],
    parent: {
      subscription_item_details: {
        subscription: subscription.id,
        subscription_item: "si_priceincrease",
        proration: false,
      },
    },
  });
  let previewHasMore = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (request) => {
    const path = new URL(String(request)).pathname;
    if (path === `/v1/subscriptions/${subscription.id}`) {
      return Response.json(subscription);
    }
    if (path === "/v1/invoices/create_preview") {
      return Response.json({
        livemode: false,
        customer: subscription.customer,
        parent: { subscription_details: { subscription: subscription.id } },
        amount_due: 1500,
        currency: "usd",
        discounts: [],
        lines: { has_more: previewHasMore, data: [line(1500)] },
      });
    }
    if (path === "/v1/invoices/in_paid_cycle") {
      return Response.json({
        id: "in_paid_cycle",
        livemode: false,
        status: "paid",
        billing_reason: "subscription_cycle",
        customer: subscription.customer,
        parent: { subscription_details: { subscription: subscription.id } },
        discounts: [],
        lines: { has_more: false, data: [line(1500, 750)] },
      });
    }
    if (path === "/v1/payment_methods/pm_priceincrease") {
      return Response.json({
        id: "pm_priceincrease",
        customer: subscription.customer,
        livemode: false,
        type: "card",
        card: { brand: "visa", last4: "4242" },
      });
    }
    return new Response("Not found", { status: 404 });
  });
  const stripe = new Stripe("sk_test_reminderfixture", {
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  const send = vi.fn(async (_message: MailMessage) => ({}));
  setMailAdapter({ send });
  await syncStripeSubscriptionReminderSchedule({
    scope,
    subscriptionId: subscription.id,
    customerId: subscription.customer,
    signupId: subscription.metadata.tancommerceSignup,
    email: "shopper@example.test",
    recurring: { interval: "year", intervalCount: 1 },
    renewalAt: renewalSeconds,
    policy: { yearly: [7, 1] },
  });
  await expect(
    processDueStripeSubscriptionReminders({
      stripe,
      scope,
      contactEmail: "support@example.test",
      manageSubscriptionUrl: () => "https://store.example.test/account/subscription",
      now,
    }),
  ).resolves.toMatchObject({ sent: 1 });
  expect(send.mock.calls[0]?.[0].text).toContain("increased from $7.50 to $15.00");
  previewHasMore = true;
  await expect(
    processDueStripeSubscriptionReminders({
      stripe,
      scope,
      contactEmail: "support@example.test",
      manageSubscriptionUrl: () => "https://store.example.test/account/subscription",
      now: now + 4 * 86_400_000 + 60_000,
    }),
  ).resolves.toMatchObject({ sent: 1 });
  expect(send.mock.calls[1]?.[0].text).not.toContain("increased from");
});

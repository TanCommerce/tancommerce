import { createHash, randomUUID } from "node:crypto";
import { commitDocument } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { stripeBillingRecordCollection } from "../src/collections/index.ts";
import { createStorefrontStripeBilling } from "../src/stripe-billing-store.ts";
import { context } from "./checkout-fixture.ts";

afterEach(() => {
  setMailAdapter(null);
  vi.unstubAllGlobals();
});

it("sends a staff-requested UK notice and preserves its deadline on resend", async () => {
  const signupId = randomUUID();
  const account = "acct_manual_notice_fixture";
  const customer = "cus_manualnoticefixture";
  const subscriptionId = "sub_manualnoticefixture";
  const renewalAt = Math.floor(Date.now() / 1000) + 30 * 86_400;
  const subscription = {
    id: subscriptionId,
    livemode: false,
    customer,
    collection_method: "charge_automatically",
    status: "active",
    start_date: Date.UTC(2027, 0, 1) / 1000,
    metadata: { tancommerceSignup: signupId },
    default_payment_method: "pm_manualnoticefixture",
    items: {
      has_more: false,
      data: [
        {
          id: "si_manualnoticefixture",
          current_period_end: renewalAt,
          price: {
            id: "price_manualnoticefixture",
            recurring: { interval: "year", interval_count: 1 },
          },
        },
      ],
    },
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (request) => {
    const url = new URL(String(request));
    if (url.pathname === "/v1/account") {
      return Response.json({ id: account, livemode: false });
    }
    if (url.pathname === `/v1/subscriptions/${subscriptionId}`) {
      return Response.json(subscription);
    }
    if (url.pathname === "/v1/invoices/create_preview") {
      return Response.json({
        livemode: false,
        customer,
        parent: { subscription_details: { subscription: subscriptionId } },
        amount_due: 1200,
        currency: "usd",
        default_payment_method: "pm_manualnoticefixture",
        discounts: [],
        lines: { has_more: false, data: [] },
      });
    }
    if (url.pathname === "/v1/payment_methods/pm_manualnoticefixture") {
      return Response.json({
        id: "pm_manualnoticefixture",
        livemode: false,
        customer,
        type: "card",
        card: { brand: "visa", last4: "4242" },
      });
    }
    return new Response("Not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  const send = vi.fn(async (_message: MailMessage) => ({}));
  setMailAdapter({ send });
  const recordId = createHash("sha256")
    .update(JSON.stringify([account, false, "signup", signupId]))
    .digest("hex");
  await commitDocument(
    stripeBillingRecordCollection.name,
    recordId,
    {
      published: false,
      recordKey: recordId,
      data: {
        owner: "shopper",
        customerId: customer,
        billingCountrySnapshot: "GB",
        priceId: "price_manualnoticefixture",
        email: "shopper@example.test",
        startedAt: Date.now(),
        successUrl: "https://store.example.test/account/subscription",
        cancelUrl: "https://store.example.test/account/subscription",
        subscriptionId,
      },
    },
    { ctx: context, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  const billing = createStorefrontStripeBilling({
    secretKey: "sk_test_manualnoticefixture",
    webhookSecret: "whsec_manualnoticefixture",
    priceId: "price_manualnoticefixture",
    subscriptionReminders: {
      policy: {},
      contactEmail: "support@example.test",
      manageSubscriptionUrl: () => "https://store.example.test/account/subscription",
    },
  });

  const first = await billing.sendManualCoolingOffNotice({
    actor: "staff-user",
    signupId,
    requestId: randomUUID(),
  });
  const resent = await billing.sendManualCoolingOffNotice({
    actor: "staff-user",
    signupId,
    requestId: randomUUID(),
  });
  expect(first).toMatchObject({ status: "sent", reused: false });
  expect(resent).toMatchObject({ status: "sent", reused: false });
  expect(send).toHaveBeenCalledTimes(2);
  const firstText = send.mock.calls[0]?.[0].text ?? "";
  const secondText = send.mock.calls[1]?.[0].text ?? "";
  expect(firstText).toContain("UK cooling-off notice");
  expect(secondText).toContain("UK cooling-off notice");
  const deadline = firstText.match(/cancel for a refund until ([^.]+)/)?.[1];
  expect(deadline).toBeTruthy();
  expect(firstText).toContain("you may cancel for a refund until");
  expect(send.mock.calls[0]?.[0].subject).toContain(deadline ?? "");
  expect(secondText).toContain(`cancel for a refund until ${deadline}`);
  expect(secondText).toContain("keeps the original deadline unchanged");
  expect(send.mock.calls[1]?.[0].subject).toContain(deadline ?? "");
  expect(send.mock.calls[0]?.[0].idempotencyKey).not.toBe(send.mock.calls[1]?.[0].idempotencyKey);
});

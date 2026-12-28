import { createHash } from "node:crypto";
import { commitDocument, listAs, runEventDispatch } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { deliverStripePayoutEmail } from "../src/stripe-connect-payout.ts";
import { setMailAdapter } from "../src/mail.ts";
import { context, stripeFixture, webhook, webhookSecret } from "./checkout-fixture.ts";

function event(type: string, account?: string) {
  return JSON.stringify({
    id: "evt_payout",
    type,
    account,
    livemode: false,
    data: { object: { object: "payout", id: "po_fixture" } },
  });
}
const list = () => listAs(context, { collection: "stripe_connect_payout" });
const hash = (args: Array<string>) =>
  createHash("sha256").update(JSON.stringify(args)).digest("hex");
it("reconciles signed Connect payouts through the verified seller association", async () => {
  const scope = { marketplace: "market-test", account: "acct_fixture", environment: "test" };
  const association = {
    scope,
    providerId: "stripe",
    sellerId: "seller-test",
    subjectHash: createHash("sha256").update("seller-subject").digest("hex"),
    providerAccountRef: "acct_recipient",
    country: "US",
    currency: "USD",
    proofHash: "b".repeat(64),
    checkedAt: 1,
    eligibility: "unchecked",
    actor: "staff",
  };
  await commitDocument(
    "marketplace_seller_account",
    "account-" + hash(["stripe", scope.account, scope.environment, association.providerAccountRef]),
    { association: { ...association, kind: "account" }, published: false },
    { ctx: context },
  );
  await commitDocument(
    "marketplace_seller_account",
    "seller-" +
      hash([
        "stripe",
        scope.marketplace,
        scope.account,
        scope.environment,
        association.sellerId,
        "USD",
      ]),
    { association: { ...association, kind: "seller" }, published: false },
    { ctx: context },
  );
  const stripe = stripeFixture();
  const fixtureFetch = stripe.fetchStripe.getMockImplementation();
  let payoutStatus = "paid";
  const accounts: Array<string | null> = [];
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_platform");
  vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", webhookSecret);
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/v1/payouts/po_fixture") {
      accounts.push(request.headers.get("Stripe-Account"));
      return Response.json({
        object: "payout",
        id: "po_fixture",
        livemode: false,
        amount: 1000,
        currency: "usd",
        arrival_date: 1_700_000_000,
        created: 1_699_000_000,
        method: "standard",
        type: "bank_account",
        status: payoutStatus,
        destination: "private-bank-account",
      });
    }
    if (!fixtureFetch) {
      throw new Error("Stripe fixture missing");
    }
    return fixtureFetch(input, init);
  });
  expect((await webhook(event("payout.paid", "acct_unmatched"))).status).toBe(204);
  expect((await webhook(event("payout.paid"))).status).toBe(204);
  expect(accounts).toEqual([]);
  expect((await webhook(event("payout.paid", "acct_recipient"), event("payout.paid"))).status).toBe(
    400,
  );
  const paid = event("payout.paid", "acct_recipient");
  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  try {
    expect((await webhook(paid)).status).toBe(204);
    expect((await webhook(paid)).status).toBe(204);
    await runEventDispatch();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: "seller@example.test",
        subject: "Your Stripe payout is on its way",
        idempotencyKey: expect.stringMatching(/^tancommerce-stripe-payout-[a-f0-9]{64}$/),
      }),
    );
  } finally {
    setMailAdapter(null);
  }
  expect(accounts).toEqual(["acct_recipient", "acct_recipient"]);
  const first = (await list()).items;
  expect(first).toHaveLength(1);
  expect(first[0]?.doc).toMatchObject({
    published: false,
    sellerId: "seller-test",
    payout: { status: "paid", amount: 1000, currency: "usd" },
  });
  const payoutRecordId = first[0]?.id;
  const changedRecipient = vi.fn(async () => ({
    email: "new-seller@example.test",
    sellerSubject: "different-subject",
  }));
  setMailAdapter({ send });
  try {
    await deliverStripePayoutEmail(
      { payoutRecordId },
      {
        marketplaceId: "market-test",
        resolveRecipient: changedRecipient,
      },
    );
    expect(changedRecipient).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    setMailAdapter(null);
  }
  expect(JSON.stringify(first)).not.toContain("private-bank-account");
  payoutStatus = "pending";
  expect((await webhook(event("payout.created", "acct_recipient"))).status).toBe(204);
  expect((await list()).items).toEqual(first);
  payoutStatus = "failed";
  expect((await webhook(event("payout.failed", "acct_recipient"))).status).toBe(204);
  expect((await list()).items[0]?.doc.payout).toMatchObject({ status: "failed" });
}, 20_000);

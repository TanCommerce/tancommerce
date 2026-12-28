import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { readAuthorizedStoreOrder } from "../src/order-administration.ts";
import { stripeOrderDisputeCollection } from "../src/collections/index.ts";
import {
  checkoutEvent,
  confirmShopper,
  owner,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

it("records verified Stripe dispute observations once per delivery for a captured order", async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stripe = stripeFixture();
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_purchase", session))).status).toBe(204);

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
  const fallback = stripe.fetchStripe.getMockImplementation();
  const readDispute = vi.fn(() => Response.json(dispute));
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/v1/disputes/du_fixture") {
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
  stripe.settings.account = "acct_foreign";
  expect((await webhook(created)).status).toBe(204);
  expect((await observations()).items).toHaveLength(0);

  stripe.settings.account = "acct_fixture";
  expect((await webhook(created)).status).toBe(204);
  expect((await webhook(created)).status).toBe(204);
  expect(readDispute).toHaveBeenCalledTimes(2);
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
        status: "needs_response",
        amount: 2300,
        currency: "USD",
        evidenceDueAt: new Date(1_900_000_000 * 1000).toISOString(),
      },
    ],
  });
  dispute.status = "won";
  dispute.evidence_details.due_by = 0;
  expect((await webhook(event("evt_disputeclosed", "charge.dispute.closed"))).status).toBe(204);

  const { items } = await observations();
  expect(items).toHaveLength(3);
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
}, 20_000);

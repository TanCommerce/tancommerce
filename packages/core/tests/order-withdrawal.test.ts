import { randomUUID } from "node:crypto";
import { commitDocument, getAs, listAs, runEventDispatch } from "@tanstack/cms-core/server";
import { afterAll, expect, it } from "vite-plus/test";
import { z } from "zod";
import { setMailAdapter } from "../src/mail.ts";
import { tancommerce } from "../src/index.ts";
import {
  confirmShopper,
  context,
  op,
  owner,
  setItem,
  staff,
  viewer,
  withdrawalFixture,
} from "./checkout-fixture.ts";

withdrawalFixture.enabled = true;
afterAll(() => {
  withdrawalFixture.enabled = false;
});

it("rejects marketplace withdrawal configuration until tenant-scoped intake is supported", () => {
  expect(() =>
    tancommerce({
      orderWithdrawal: {
        origin: "https://store.example.test",
        merchantEmails: ["merchant@example.test"],
        admit: async () => true,
        authorizeReview: async () => true,
      },
      stripeMarketplace: {
        scope: { marketplace: "market-a", account: "acct_platform", environment: "test" },
        resolveSellerSubjects: async () => [],
        recoveryScheduled: true,
      },
    }),
  ).toThrow("single-store");
});

async function createOrder() {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("Missing checkout attempt");
  }
  const quote = z
    .object({
      currency: z.string(),
      payableAmount: z.int(),
      items: z.array(z.record(z.string(), z.unknown())),
    })
    .parse(attempt.doc.quote);
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: "TC-WITHDRAWAL",
      customerEmail: "shopper@example.test",
      placedAt: "2020-01-01T00:00:00.000Z",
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
  return checkout.id;
}

function submission(
  overrides: Partial<{
    requestId: string;
    firstName: string;
    lastName: string;
    email: string;
    confirmEmail: string;
    orderNumber: string;
    scope: "full" | "items";
    details: string;
  }> = {},
) {
  return {
    requestId: randomUUID(),
    firstName: "Ada",
    lastName: "Example",
    email: "shopper@example.test",
    confirmEmail: "shopper@example.test",
    orderNumber: "TC-WITHDRAWAL",
    scope: "full",
    details: "",
    ...overrides,
  };
}

function submit(input: object, requestOrigin?: string) {
  return op("tancommerceSubmitOrderWithdrawal", { method: "POST", input, requestOrigin });
}

it("accepts matched and unmatched requests privately, deduplicates and leaves orders unchanged", async () => {
  const orderId = await createOrder();
  const messages: Array<{ to: string | Array<string>; text: string; idempotencyKey?: string }> = [];
  setMailAdapter({
    async send(message) {
      if (message.subject.startsWith("Order withdrawal")) {
        messages.push(message);
      }
      return {};
    },
  });
  try {
    const input = submission({ scope: "items", details: "The mug" });
    const replies = await Promise.all([
      submit(input),
      submit(input),
      submit(
        submission({
          orderNumber: "unknown",
          email: "other@example.test",
          confirmEmail: "other@example.test",
        }),
      ),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    expect(new Set(await Promise.all(replies.map((reply) => reply.text()))).size).toBe(1);
    expect(messages).toHaveLength(0);
    await runEventDispatch();
    expect(messages).toHaveLength(4);
    expect(new Set(messages.map((message) => message.idempotencyKey)).size).toBe(4);
    expect(messages.some((message) => message.text.includes("Review manually"))).toBe(true);
    expect(messages.some((message) => message.text.includes("more than 14 days"))).toBe(true);
    expect((await getAs(context, { collection: "order", id: orderId }))?.doc).toMatchObject({
      status: "processing",
      paymentStatus: "paid",
    });
    expect((await listAs(context, { collection: "order_note" })).items).toHaveLength(1);
    for (const token of [undefined, owner, viewer]) {
      const result = await op("tancommerceListOrderWithdrawals", { token });
      expect(result.status).toBe(403);
      const generic = await op("list", {
        token,
        input: { collection: "order_withdrawal_request" },
      });
      expect(await generic.json()).toMatchObject({ result: { items: [], total: 0 } });
    }
    const response = await op("tancommerceListOrderWithdrawals", {
      token: staff,
      input: { limit: 1 },
    });
    expect(response.status).toBe(200);
    const first = z
      .object({
        result: z.object({
          items: z.array(
            z.object({ id: z.hash("sha256"), revision: z.int(), orderId: z.string().optional() }),
          ),
          nextCursor: z.string().nullable(),
        }),
      })
      .parse(await response.json()).result;
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const next = await op("tancommerceListOrderWithdrawals", {
      token: staff,
      input: { limit: 1, cursor: first.nextCursor },
    });
    expect(await next.json()).toMatchObject({
      result: { items: [expect.any(Object)], nextCursor: null },
    });
    const target = first.items[0];
    const denied = await op("tancommerceReviewOrderWithdrawal", {
      token: viewer,
      method: "POST",
      input: { id: target.id, revision: target.revision },
    });
    expect(denied.status).toBe(403);
    const reviewed = await op("tancommerceReviewOrderWithdrawal", {
      token: staff,
      method: "POST",
      input: { id: target.id, revision: target.revision },
    });
    expect(reviewed.status).toBe(200);
    const stale = await op("tancommerceReviewOrderWithdrawal", {
      token: staff,
      method: "POST",
      input: { id: target.id, revision: target.revision },
    });
    expect(stale.status).toBe(409);
  } finally {
    setMailAdapter(null);
  }
}, 30_000);

it("rejects invalid, cross-origin and rate-limited submissions without recording them", async () => {
  expect((await submit(submission({ confirmEmail: "different@example.test" }))).status).toBe(400);
  expect((await submit(submission({ scope: "items", details: "" }))).status).toBe(400);
  expect((await submit(submission(), "https://other.example.test")).status).toBe(403);
  expect(
    (
      await submit(
        submission({ email: "blocked@example.test", confirmEmail: "blocked@example.test" }),
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect((await listAs(context, { collection: "order_withdrawal_request" })).items).toHaveLength(0);
});

it("preserves requests when notification delivery fails and retries with stable keys", async () => {
  let failing = true;
  const keys: Array<string | undefined> = [];
  setMailAdapter({
    async send(message) {
      if (!message.subject.startsWith("Order withdrawal")) {
        return {};
      }
      keys.push(message.idempotencyKey);
      if (failing) {
        throw new Error("mail unavailable");
      }
      return {};
    },
  });
  try {
    expect((await submit(submission({ orderNumber: "unknown" }))).status).toBe(200);
    await runEventDispatch();
    expect(keys.length).toBeGreaterThan(0);
    expect((await listAs(context, { collection: "order_withdrawal_request" })).items).toHaveLength(
      1,
    );
    failing = false;
    await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() });
    expect(keys.length).toBeGreaterThan(2);
    expect(new Set(keys).size).toBe(2);
  } finally {
    setMailAdapter(null);
  }
});

import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { checkoutAttemptCollection, orderCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { createMarketplaceAllocation } from "../src/marketplace-allocation.ts";
import { deliverMarketplaceSellerOrderEmails } from "../src/marketplace-seller-order-email.ts";
import { confirmShopper, context, owner, setItem } from "./checkout-fixture.ts";

afterEach(() => setMailAdapter(null));

it("sends one seller-scoped notice per allocation and retries with stable delivery keys", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 2);
  const { id } = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: checkoutAttemptCollection.name, id });
  if (!attempt) {
    throw new Error("Expected a checkout attempt.");
  }
  const quote = z
    .object({
      currency: z.string(),
      payableAmount: z.int(),
      items: z.array(z.object({ variantId: z.string(), quantity: z.int(), unitAmount: z.int() })),
    })
    .parse(attempt.doc.quote);
  const allocation = createMarketplaceAllocation({
    marketplaceId: "market-a",
    currency: quote.currency,
    payableAmount: quote.payableAmount,
    defaultCommissionBps: 100,
    policyRevision: "1",
    feeBearer: "platform",
    routing: "fulfillment",
    shipping: 0,
    tax: 0,
    discounts: [],
    lines: quote.items.map(({ variantId, quantity, unitAmount }) => ({
      id: variantId,
      quantity,
      unitAmount,
      sellerId: variantId === "sand" ? "alice" : "bob",
    })),
  });
  await commitDocument(
    checkoutAttemptCollection.name,
    id,
    {
      ...attempt.doc,
      marketplaceEnabled: true,
      marketplaceAllocation: allocation,
      paymentStatus: "paid",
      reservationState: "consumed",
    },
    { ctx: context },
  );

  const order = {
    checkoutAttemptId: id,
    orderNumber: "TC-100",
    currency: quote.currency,
    amount: quote.payableAmount,
    items: quote.items,
    published: false,
    customerEmail: "shopper@example.test",
    fulfillmentStatus: "ready",
    status: "on-hold",
    paymentStatus: "paid",
  };
  await commitDocument(orderCollection.name, id, order, { ctx: context });
  const send = vi
    .fn<(message: MailMessage) => Promise<{ id: string }>>()
    .mockResolvedValueOnce({ id: "accepted" })
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValue({ id: "accepted" });
  setMailAdapter({ send });
  const options = {
    resolveRecipient: vi.fn(({ sellerId }: { sellerId: string }) => `${sellerId}@example.test`),
  };
  const storeId = z.string().parse(attempt.doc.storeId);
  const deliver = () => deliverMarketplaceSellerOrderEmails(storeId, id, options);

  await deliver();
  expect(send).not.toHaveBeenCalled();
  await commitDocument(
    orderCollection.name,
    id,
    { ...order, status: "processing" },
    { ctx: context },
  );
  await deliverMarketplaceSellerOrderEmails("different-store", id, options);
  expect(send).not.toHaveBeenCalled();
  await expect(deliver()).rejects.toThrow("delivery failed");
  await deliver();
  expect(send).toHaveBeenCalledTimes(4);
  const [first, second, replayFirst, replaySecond] = send.mock.calls.map(([message]) => message);
  expect(first).toMatchObject({
    to: "alice@example.test",
    text: expect.stringContaining("1 × sand"),
  });
  expect(second).toMatchObject({
    to: "bob@example.test",
    text: expect.stringContaining("2 × slate"),
  });
  expect(first?.text).not.toMatch(/slate|shopper@/);
  expect(second?.text).not.toMatch(/sand|shopper@/);
  expect(first?.idempotencyKey).toBe(replayFirst?.idempotencyKey);
  expect(second?.idempotencyKey).toBe(replaySecond?.idempotencyKey);
  expect(first?.idempotencyKey).not.toBe(second?.idempotencyKey);
});

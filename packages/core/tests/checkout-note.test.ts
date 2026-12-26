import { randomUUID } from "node:crypto";
import { getAs, listAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  checkoutEvent,
  context,
  getQuoteVersion,
  op,
  otherShopper,
  owner,
  setAdjustments,
  staff,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

async function confirm(version: string, requestId: string, customerNote: unknown) {
  return op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: { quoteVersion: version, requestId, customerNote },
  });
}

it("binds a plain-text checkout note to the request and keeps it private until staff read it", async () => {
  await setItem(owner, "sand", 1);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  for (const invalid of ["x".repeat(1001), "bad\u0000note", { html: "bad" }]) {
    expect((await confirm(version, randomUUID(), invalid)).status).toBe(400);
  }
  const response = await confirm(version, requestId, "  Leave at door\r\nThank you  ");
  expect(response.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await response.json());
  expect((await confirm(version, requestId, "Leave at door\nThank you")).status).toBe(200);
  expect((await confirm(version, requestId, "Different instructions")).status).toBe(409);
  expect((await confirm(version, requestId, "")).status).toBe(409);
  const retryWithoutNote = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: { quoteVersion: version, requestId },
  });
  expect(retryWithoutNote.status).toBe(200);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: result.id });
  expect(attempt?.doc.customerNote).toBe("Leave at door\nThank you");
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, result.id)).status).toBe(200);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: result.id }))?.doc.customerNote,
  ).toBe("Leave at door\nThank you");
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_checkoutnote", session))).status).toBe(204);
  expect(await getAs(context, { collection: "order", id: result.id })).toMatchObject({
    doc: { customerNote: "Leave at door\nThank you" },
  });
  const shopper = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: result.id },
  });
  expect(shopper.status).toBe(200);
  expect(JSON.stringify(await shopper.json())).not.toContain("Leave at door");
  const exported = await op("tancommerceExportMyCommerceDataPage", {
    token: owner,
    method: "POST",
    input: { limit: 25 },
  });
  expect(exported.status).toBe(200);
  expect(JSON.stringify(await exported.json())).toContain("Leave at door");
  const admin = await op("tancommerceGetAdminOrder", {
    token: staff,
    input: { orderId: result.id },
  });
  expect(admin.status).toBe(200);
  expect(await admin.json()).toMatchObject({
    result: { customerNote: "Leave at door\nThank you" },
  });
  expect(
    (await op("tancommerceGetAdminOrder", { token: owner, input: { orderId: result.id } })).status,
  ).toBe(403);
  expect(
    (await op("tancommerceGetMyOrder", { token: otherShopper, input: { orderId: result.id } }))
      .status,
  ).toBe(404);
});

it("copies the note to zero-total orders without a payment provider", async () => {
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await setItem(owner, "sand", 1);
  const response = await confirm(await getQuoteVersion(owner), randomUUID(), "Gift wrap");
  expect(response.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await response.json());
  expect((await getAs(context, { collection: "order", id: result.id }))?.doc.customerNote).toBe(
    "Gift wrap",
  );
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
});

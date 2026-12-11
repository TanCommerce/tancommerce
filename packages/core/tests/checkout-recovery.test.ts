import { discardDraft, getAs, listAudit, listAs, saveDraft } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  checkoutEvent,
  confirmShopper,
  context,
  op,
  otherShopper,
  owner,
  staff,
  editor,
  grantedStaff,
  setItem,
  start,
  stripeFixture,
  variant,
  webhook,
  webhookSecret,
  writeVariant,
} from "./checkout-fixture.ts";

const list = (token: string | undefined, kind = "payment") =>
  op("tancommerceListCheckoutRecovery", { token, input: { kind } });
const retry = (token: string, confirmationId: string) =>
  op("tancommerceRetryPaymentConfirmation", { token, method: "POST", input: { confirmationId } });

it("lists and replays a verified event with staff authorization and an audit trail", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  const body = checkoutEvent("evt_staffretry", session);
  expect((await webhook(body)).status).toBe(503);
  const receipt = (await listAs(context, { collection: "payment_confirmation" })).items[0];
  for (const token of [owner, editor]) {
    expect((await list(token)).status).toBe(403);
    expect((await retry(token, receipt.id)).status).toBe(403);
  }
  expect((await list(undefined)).status).toBe(401);
  expect(await getAs(context, { collection: "payment_confirmation", id: receipt.id })).toEqual(
    receipt,
  );
  const projected = await list(grantedStaff);
  expect(projected.status).toBe(200);
  expect(await projected.json()).toEqual({
    result: {
      nextCursor: null,
      items: [
        {
          confirmationId: receipt.id,
          checkoutId: checkout.id,
          stripeAccountId: "acct_fixture",
          stripeEventId: "evt_staffretry",
          stripeSessionId: "cs_test_1",
          stripePaymentIntentId: "pi_cs_test_1",
          processingState: "pending",
          outcome: "paid",
          diagnosticCode: "missing_evidence",
          expectedAmount: 2300,
          expectedCurrency: "USD",
          observedAmount: null,
          observedCurrency: null,
        },
      ],
    },
  });
  stripe.capture(session);
  await saveDraft("product_variant", "sand", { ...variant, sku: "DRAFT-SAND" });
  expect((await retry(staff, receipt.id)).status).toBeGreaterThanOrEqual(400);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect(await discardDraft("product_variant", "sand")).toBe(true);
  const responses = await Promise.all([retry(staff, receipt.id), retry(grantedStaff, receipt.id)]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect(await listAudit()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actor: "staff", action: "tancommerce.retry-payment.processed" }),
    ]),
  );
  expect(await (await retry(staff, receipt.id)).json()).toMatchObject({
    result: { processingState: "processed" },
  });
});

it("preserves an ignored mismatch when staff retries it after provider evidence changes", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await start(owner, checkout.id);
  const [session] = stripe.created.values();
  stripe.capture(session, { amount_received: 1 });
  expect((await webhook(checkoutEvent("evt_ignoredstaff", session))).status).toBe(204);
  const { items } = await listAs(context, { collection: "payment_confirmation" });
  stripe.capture(session);
  expect(await (await retry(staff, items[0].id)).json()).toMatchObject({
    result: { processingState: "ignored" },
  });
  expect(await getAs(context, { collection: "payment_confirmation", id: items[0].id })).toEqual(
    items[0],
  );
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
});

it("retries fulfillment with the original paid order and allocates every line once", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await start(owner, checkout.id);
  const [session] = stripe.created.values();
  stripe.capture(session);
  await writeVariant("slate", { inventory: 0 });
  expect((await webhook(checkoutEvent("evt_staffstock", session))).status).toBe(204);
  const fulfill = (token: string) =>
    op("tancommerceRetryFulfillment", { token, method: "POST", input: { orderId: checkout.id } });
  const before = await getAs(context, { collection: "order", id: checkout.id });
  expect((await fulfill(editor)).status).toBe(403);
  expect(await getAs(context, { collection: "order", id: checkout.id })).toEqual(before);
  expect(await (await fulfill(staff)).json()).toMatchObject({
    result: { fulfillmentStatus: "exception" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  await writeVariant("slate", { inventory: 1 });
  await setItem(otherShopper, "slate", 1);
  const blocker = await confirmShopper(otherShopper);
  expect(await (await fulfill(staff)).json()).toMatchObject({
    result: { fulfillmentStatus: "exception" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  await writeVariant("slate", { inventory: 2 });
  for (const response of await Promise.all([fulfill(staff), fulfill(staff)])) {
    expect(await response.json()).toMatchObject({ result: { fulfillmentStatus: "ready" } });
  }
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(1);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: blocker.id }))?.doc
      .reservationState,
  ).toBe("held");
  expect((await getAs(context, { collection: "order", id: checkout.id }))?.doc).toMatchObject({
    stripePaymentIntentId: before?.doc.stripePaymentIntentId,
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
  });
});

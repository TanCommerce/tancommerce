import { randomUUID } from "node:crypto";
import {
  commitDocument,
  discardDraft,
  getAs,
  listAudit,
  listAs,
  publicContext,
  saveDraft,
} from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { checkoutRecoveryOps } from "../src/checkout-recovery-ops.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import { marketplaceRecoveryOps } from "../src/marketplace-recovery-ops.ts";
import { stripeEventIds } from "../src/payment-provider/stripe-event-identity.ts";
import {
  assertNonMarketplaceRecoveryTarget,
  listCheckoutRecovery,
} from "../src/checkout-recovery.ts";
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

it("rejects agent and requestless recovery calls even with an administrator session", async () => {
  const [listing, payment, fulfillment] = checkoutRecoveryOps(async () => true);
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request("https://shop.example"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  for (const denied of [
    { ...ctx, actor: "mcp" },
    { ...ctx, actor: "content-agent" },
    { ...ctx, request: undefined },
    { ...ctx, session: { ...ctx.session, agent: "automated" } },
  ]) {
    await expect(listing.run({ kind: "payment" }, denied)).rejects.toThrow("access");
    await expect(payment.run({ confirmationId: "missing" }, denied)).rejects.toThrow("access");
    await expect(fulfillment.run({ orderId: "missing" }, denied)).rejects.toThrow("access");
  }
});

it("requires a separate explicit store-wide marketplace recovery grant even for an admin", async () => {
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request("https://shop.example"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  for (const options of [
    { marketplaceEnabled: true },
    { marketplaceEnabled: true, authorizeGlobal: async () => false },
  ]) {
    const [listing, payment, fulfillment] = checkoutRecoveryOps(undefined, options);
    await expect(listing.run({ kind: "payment" }, ctx)).rejects.toThrow("Global marketplace");
    await expect(payment.run({ confirmationId: "missing" }, ctx)).rejects.toThrow(
      "Global marketplace",
    );
    await expect(fulfillment.run({ orderId: "missing" }, ctx)).rejects.toThrow(
      "Global marketplace",
    );
  }
  const grant = vi.fn(async () => true);
  const [listing] = checkoutRecoveryOps(undefined, {
    marketplaceEnabled: true,
    authorizeGlobal: grant,
  });
  expect(await listing.run({ kind: "payment" }, ctx)).toEqual({ items: [], nextCursor: null });
  expect(grant).toHaveBeenCalledOnce();
});

it("continues to protect marketplace history when marketplace configuration is removed", async () => {
  await setItem(owner, "sand", 1);
  const pricing = {
    request: new Request("https://shop.example"),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "fulfillment" as const,
        lines: [{ variantId: "sand", sellerId: "a" }],
        discounts: [],
      }),
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  const checkout = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    quote.version,
    randomUUID(),
    pricing,
  );
  const confirmationId = stripeEventIds("acct_market", "evt_market", false).scoped;
  await commitDocument(
    "payment_confirmation",
    confirmationId,
    {
      stripeEventId: "evt_market",
      stripeAccountId: "acct_market",
      stripeSessionId: "cs_test_market",
      livemode: false,
      checkoutAttemptId: checkout.id,
      outcome: "paid",
      processingState: "pending",
      published: false,
    },
    { ctx: context },
  );
  expect(await listCheckoutRecovery("payment", undefined, true)).toEqual({
    items: [],
    nextCursor: null,
  });
  await expect(assertNonMarketplaceRecoveryTarget("payment", confirmationId)).rejects.toThrow(
    "not found",
  );
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request("https://shop.example"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  const [denied] = checkoutRecoveryOps();
  await expect(denied.run({ kind: "payment" }, ctx)).rejects.toThrow("Global marketplace");
  const [allowed] = checkoutRecoveryOps(undefined, {
    marketplaceEnabled: false,
    authorizeGlobal: async () => true,
  });
  expect(await allowed.run({ kind: "payment" }, ctx)).toMatchObject({
    items: [{ confirmationId }],
  });
  let allowedScope = false;
  const scoped = marketplaceRecoveryOps({
    listAuthorizedTargets: async () => ({ targetIds: [confirmationId], nextCursor: null }),
    authorize: async ({ checkoutId }) => allowedScope && checkoutId === checkout.id,
  });
  expect(await scoped[0].run({ kind: "payment" }, ctx)).toEqual({ items: [], nextCursor: null });
  await expect(scoped[1].run({ kind: "payment", targetId: confirmationId }, ctx)).rejects.toThrow(
    "not found",
  );
  expect(
    (await getAs(context, { collection: "payment_confirmation", id: confirmationId }))?.doc
      .processingState,
  ).toBe("pending");
  allowedScope = true;
  const page = await scoped[0].run({ kind: "payment" }, ctx);
  expect(page).toMatchObject({ items: [{ confirmationId, checkoutId: checkout.id }] });
  expect(JSON.stringify(page)).not.toContain("acct_market");
  await expect(scoped[0].run({ kind: "payment" }, { ...ctx, actor: "mcp" })).rejects.toThrow(
    "access",
  );
  const savedAttempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!savedAttempt) {
    throw new Error("checkout missing");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...savedAttempt.doc, paymentStatus: "paid", reservationState: "released" },
    { ctx: context },
  );
  await commitDocument(
    "order",
    checkout.id,
    {
      checkoutAttemptId: checkout.id,
      orderNumber: checkout.id,
      amount: 2300,
      currency: "USD",
      status: "paid",
      paymentStatus: "paid",
      fulfillmentStatus: "exception",
      items: [{ variantId: "sand", quantity: 1, unitAmount: 2300 }],
      published: false,
    },
    { ctx: context },
  );
  allowedScope = false;
  await expect(scoped[1].run({ kind: "fulfillment", targetId: checkout.id }, ctx)).rejects.toThrow(
    "not found",
  );
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  allowedScope = true;
  expect(await scoped[1].run({ kind: "fulfillment", targetId: checkout.id }, ctx)).toMatchObject({
    fulfillmentStatus: "ready",
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
});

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

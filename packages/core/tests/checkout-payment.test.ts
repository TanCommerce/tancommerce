import { createHash, randomUUID } from "node:crypto";
import {
  commitDocument,
  discardDraft,
  getAs,
  getStorage,
  listAs,
  listPending,
  saveDraft,
} from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { readCatalog } from "../src/catalog.ts";
import { calculateCheckoutTax } from "../src/tax-checkout.ts";
import {
  owner,
  otherShopper,
  guest,
  staff,
  context,
  variant,
  noAdjustments,
  warn,
  op,
  setItem,
  getQuoteVersion,
  confirm,
  start,
  checkoutStatus,
  confirmShopper,
  stripeFixture,
  webhookSecret,
  webhook,
  checkoutEvent,
  writeVariant,
  setAdjustments,
  resolveStripeCustomerId,
} from "./checkout-fixture.ts";

function startWithEmail(input: { checkoutId: string; customerEmail: string }) {
  return op("tancommerceStartCheckout", { token: owner, method: "POST", input });
}

it("completes a zero-total checkout without contacting Stripe and returns the same order on retry", async () => {
  const product = await getAs(context, { collection: "product", id: "mug" });
  if (!product) {
    throw new Error("The fixture product is missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...product.doc, costCents: 300 },
    { ctx: context, expectedRevision: z.int().positive().parse(product.doc._revision) },
  );
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await setItem(owner, "sand", 1);
  const quoteVersion = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const stripe = stripeFixture();

  const firstResponse = await confirm(owner, quoteVersion, requestId, "buyer@example.test");
  expect(firstResponse.status).toBe(200);
  const first = z
    .object({
      result: z.object({
        id: z.string(),
        status: z.literal("completed"),
        payableAmount: z.literal(0),
        orderId: z.string(),
      }),
    })
    .parse(await firstResponse.json()).result;
  const checkoutId = first.id;
  expect(first.orderId).toBe(checkoutId);

  expect((await start(owner, checkoutId)).status).toBe(409);
  expect(stripe.creates).toHaveLength(0);
  expect(await (await checkoutStatus(owner, checkoutId)).json()).toMatchObject({
    result: {
      paymentStatus: "no_payment_required",
      orderId: checkoutId,
      fulfillmentStatus: "ready",
    },
  });
  expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
    doc: {
      placedAt: expect.any(String),
      amount: 0,
      status: "processing",
      paymentStatus: "no_payment_required",
      fulfillmentStatus: "ready",
      items: [{ variantId: "sand", unitCostAmount: 300 }],
      customerEmail: "buyer@example.test",
    },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect((await listAs(context, { collection: "cart" })).items).toMatchObject([
    { doc: { items: [] } },
  ]);

  const retry = await confirm(owner, quoteVersion, requestId);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({
    result: { id: checkoutId, status: "completed", orderId: checkoutId, payableAmount: 0 },
  });
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect((await checkoutStatus(otherShopper, checkoutId)).status).toBe(404);
}, 20_000);

it("persists the private checkout-time variant cost even if the catalog cost changes before payment", async () => {
  const product = await getAs(context, { collection: "product", id: "mug" });
  if (!product) {
    throw new Error("The fixture product is missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...product.doc, costCents: 300 },
    { ctx: context, expectedRevision: z.int().positive().parse(product.doc._revision) },
  );
  expect((await getAs(context, { collection: "product", id: "mug" }))?.doc.costCents).toBe(300);
  await writeVariant("sand", { costOverrideEnabled: true, costCents: 700 });
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc.orderCostSnapshot).toMatchObject({
    version: 1,
    currency: "USD",
    items: [
      { variantId: "sand", quantity: 1, unitCostAmount: 700 },
      { variantId: "slate", quantity: 1, unitCostAmount: 300 },
    ],
  });

  await writeVariant("sand", { costOverrideEnabled: true, costCents: 950 });
  const changedProduct = await getAs(context, { collection: "product", id: "mug" });
  if (!changedProduct) {
    throw new Error("The fixture product is missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...changedProduct.doc, costCents: 900 },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(changedProduct.doc._revision),
    },
  );
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_cogssnapshot", session))).status).toBe(204);

  const savedOrder = await getAs(context, { collection: "order", id: checkout.id });
  expect(savedOrder?.doc.items).toMatchObject([
    { variantId: "sand", quantity: 1, unitCostAmount: 700 },
    { variantId: "slate", quantity: 1, unitCostAmount: 300 },
  ]);
  const shopperOrder = await op("tancommerceGetMyOrder", {
    token: owner,
    input: { orderId: checkout.id },
  });
  expect(shopperOrder.status).toBe(200);
  expect(JSON.stringify(await shopperOrder.json())).not.toContain("unitCostAmount");
}, 20_000);

it("completes a zero-total managed-stock backorder without inventing inventory", async () => {
  await writeVariant("sand", { inventory: 0, backorders: "allow" });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);

  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(response.status).toBe(200);
  const checkout = z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await response.json()).result;

  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: {
      paymentStatus: "no_payment_required",
      items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }],
    },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
});

it("does not oversell when distinct zero-total checkout confirmations race", async () => {
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await writeVariant("sand", { inventory: 1 });
  await setItem(owner, "sand", 1);
  const quoteVersion = await getQuoteVersion(owner);
  const responses = await Promise.all([
    confirm(owner, quoteVersion, randomUUID()),
    confirm(owner, quoteVersion, randomUUID()),
  ]);

  expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
}, 20_000);

it("rejects negative totals before a zero-payment order or stock movement is written", async () => {
  setAdjustments({ shipping: 0, discount: 2301, tax: 0 });
  await setItem(owner, "sand", 1);

  const response = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(response.status).toBe(409);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("does not settle an ordinary Stripe payment after marketplace routing appears", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, marketplaceRouting: { provider: "stripe" } },
    { ctx: context },
  );
  expect((await webhook(checkoutEvent("evt_orphanrouting", session))).status).toBe(503);
  expect(await getAs(context, { collection: "order", id: checkout.id })).toBeNull();
}, 20_000);

it("retains a signed event while its checkout attempt is unavailable and settles after it appears", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const storage = await getStorage();
  const transaction = storage.transaction.bind(storage);
  stripe.settings.beforeCreateResponse = async (session) => {
    let hidden = false;
    storage.transaction = (run) =>
      transaction(async (tx) => {
        const get = tx.getDocument.bind(tx);
        tx.getDocument = async (collection, id) => {
          if (!hidden && collection === "checkout_attempt" && id === checkout.id) {
            hidden = true;
            return null;
          }
          return get(collection, id);
        };
        return run(tx);
      });
    try {
      const response = await webhook(checkoutEvent("evt_earlyattempt", session));
      expect(hidden).toBe(true);
      expect(response.status).toBe(503);
      const events = await listAs(context, { collection: "payment_confirmation" });
      expect(events.items).toHaveLength(1);
      expect(events.items[0]?.doc.processingState).toBe("awaiting_attempt");
    } finally {
      storage.transaction = transaction;
    }
    stripe.capture(session);
  };
  expect((await start(owner, checkout.id)).status).toBe(409);
  const events = await listAs(context, { collection: "payment_confirmation" });
  expect(events.items).toHaveLength(1);
  expect(events.items[0]?.doc.processingState).toBe("processed");
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("deduplicates signed events for an absent attempt and keeps them available for staff recovery", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  const missingId = "checkout-" + "b".repeat(64);
  const body = checkoutEvent("evt_missingattempt", {
    ...session,
    metadata: { checkoutAttemptId: missingId },
  });
  expect((await webhook(body)).status).toBe(503);
  expect((await webhook(body)).status).toBe(503);
  const events = await listAs(context, { collection: "payment_confirmation" });
  expect(events.items).toHaveLength(1);
  expect(events.items[0]?.doc).toMatchObject({
    checkoutAttemptId: missingId,
    processingState: "awaiting_attempt",
  });
  const retry = await op("tancommerceRetryPaymentConfirmation", {
    token: staff,
    method: "POST",
    input: { confirmationId: events.items[0]?.id },
  });
  expect(await retry.json()).toMatchObject({ result: { processingState: "awaiting_attempt" } });
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
}, 20_000);

it("does not let a legacy live event suppress the same Stripe event ID in test mode", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const eventId = "evt_modecollision";
  const legacyId = `stripe-event-${createHash("sha256")
    .update(JSON.stringify(["acct_fixture", eventId]))
    .digest("hex")}`;
  await commitDocument("payment_confirmation", legacyId, {
    stripeEventId: eventId,
    stripeAccountId: "acct_fixture",
    checkoutAttemptId: "checkout-" + "a".repeat(64),
    stripeSessionId: "cs_live_other",
    livemode: true,
    outcome: "paid",
    processingState: "processed",
    published: false,
  });
  expect((await webhook(checkoutEvent(eventId, session))).status).toBe(204);
  expect((await listAs(context, { collection: "payment_confirmation" })).items).toHaveLength(2);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("reuses and completes a pending legacy Stripe event in the same mode", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const eventId = "evt_legacyresume";
  const legacyId = `stripe-event-${createHash("sha256")
    .update(JSON.stringify(["acct_fixture", eventId]))
    .digest("hex")}`;
  await commitDocument("payment_confirmation", legacyId, {
    stripeEventId: eventId,
    stripeAccountId: "acct_fixture",
    checkoutAttemptId: checkout.id,
    stripeSessionId: session.id,
    stripePaymentIntentId: `pi_${session.id}`,
    amount: 2300,
    currency: "USD",
    livemode: false,
    outcome: "paid",
    processingState: "pending",
    published: false,
  });
  expect((await webhook(checkoutEvent(eventId, session))).status).toBe(204);
  const events = await listAs(context, { collection: "payment_confirmation" });
  expect(events.items).toHaveLength(1);
  expect(events.items[0]?.id).toBe(legacyId);
  expect(events.items[0]?.doc.processingState).toBe("processed");
  const orders = await listAs(context, { collection: "order" });
  expect(orders.items).toHaveLength(1);
  const placedAt = z.iso.datetime().parse(orders.items[0]?.doc.placedAt);
  const paidAt = z.iso.datetime().parse(orders.items[0]?.doc.paidAt);
  expect(Date.parse(paidAt)).toBeGreaterThanOrEqual(Date.parse(placedAt));
}, 20_000);

it("rejects a signed duplicate event ID referring to a different checkout", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "slate", 1);
  const first = await confirmShopper(owner);
  const second = await confirmShopper(otherShopper);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, first.id)).status).toBe(200);
  expect((await start(otherShopper, second.id)).status).toBe(200);
  const sessions = [...stripe.created.values()];
  const firstSession = sessions[0];
  const secondSession = sessions[1];
  if (!firstSession || !secondSession) {
    throw new Error("Expected both sessions");
  }
  stripe.capture(firstSession);
  stripe.capture(secondSession);
  expect((await webhook(checkoutEvent("evt_reused", firstSession))).status).toBe(204);
  expect((await webhook(checkoutEvent("evt_reused", secondSession))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(4);
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "processes concurrent duplicate signed events once across PostgreSQL transactions",
  async () => {
    await setItem(owner, "sand", 1);
    const checkout = await confirmShopper(owner);
    const stripe = stripeFixture();
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
    expect((await start(owner, checkout.id)).status).toBe(200);
    const [session] = stripe.created.values();
    stripe.capture(session);
    const body = checkoutEvent("evt_postgresrace", session);
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    let entered = 0;
    let release: (() => void) | undefined;
    const bothEntered = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (entered < 2) {
          entered += 1;
          if (entered === 2) {
            release?.();
          }
          await bothEntered;
        }
        return run(tx);
      });
    let responses: Array<Response>;
    try {
      responses = await Promise.all([webhook(body), webhook(body)]);
    } finally {
      storage.transaction = transaction;
    }
    expect(entered).toBe(2);
    expect(responses.map(({ status }) => status)).toEqual([204, 204]);
    expect((await listAs(context, { collection: "payment_confirmation" })).items).toHaveLength(1);
    expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(3);
  },
  30_000,
);

it("stores a private scoped identity for an authenticated Stripe event without secrets", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_scopedidentity", session))).status).toBe(204);
  const events = await listAs(context, { collection: "payment_confirmation" });
  expect(events.items).toHaveLength(1);
  expect(events.items[0]?.doc).toMatchObject({
    published: false,
    providerEventIdentity: {
      provider: "stripe",
      account: "acct_fixture",
      environment: "test",
      deliveryId: "evt_scopedidentity",
    },
  });
  expect(JSON.stringify(events.items[0]?.doc)).not.toContain(webhookSecret);
  for (const token of [undefined, owner, otherShopper, staff]) {
    const direct = await op("get", {
      token,
      input: { collection: "payment_confirmation", id: events.items[0]?.id },
    });
    expect(await direct.json()).toEqual({ result: null });
  }
}, 20_000);

it("does not settle a stored event with a conflicting scoped provider identity", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const eventId = "evt_badeventscope";
  const id = `stripe-event-${createHash("sha256")
    .update(JSON.stringify(["stripe", "acct_fixture", false, eventId]))
    .digest("hex")}`;
  await commitDocument("payment_confirmation", id, {
    stripeEventId: eventId,
    stripeAccountId: "acct_fixture",
    checkoutAttemptId: checkout.id,
    stripeSessionId: session.id,
    stripePaymentIntentId: `pi_${session.id}`,
    amount: 2300,
    currency: "USD",
    livemode: false,
    outcome: "paid",
    processingState: "pending",
    providerEventIdentity: {
      provider: "stripe",
      account: "acct_other",
      environment: "test",
      deliveryId: eventId,
    },
    published: false,
  });
  expect((await webhook(checkoutEvent(eventId, session))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("rejects staff recovery when the stored event no longer matches its durable ID", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const id = `stripe-event-${createHash("sha256")
    .update(JSON.stringify(["stripe", "acct_fixture", false, "evt_original"]))
    .digest("hex")}`;
  await commitDocument("payment_confirmation", id, {
    stripeEventId: "evt_replaced",
    stripeAccountId: "acct_fixture",
    checkoutAttemptId: checkout.id,
    stripeSessionId: session.id,
    stripePaymentIntentId: `pi_${session.id}`,
    amount: 2300,
    currency: "USD",
    livemode: false,
    outcome: "paid",
    processingState: "pending",
    providerEventIdentity: {
      provider: "stripe",
      account: "acct_fixture",
      environment: "test",
      deliveryId: "evt_replaced",
    },
    published: false,
  });
  const response = await op("tancommerceRetryPaymentConfirmation", {
    token: staff,
    method: "POST",
    input: { confirmationId: id },
  });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("rechecks stored event identity after external verification before settlement", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const eventId = "evt_eventscoperace";
  stripe.settings.beforeRetrieveSession = async () => {
    const events = await listAs(context, { collection: "payment_confirmation" });
    expect(events.items).toHaveLength(1);
    const event = events.items[0];
    if (!event) {
      throw new Error("Expected recorded event");
    }
    await commitDocument("payment_confirmation", event.id, {
      ...event.doc,
      providerEventIdentity: {
        provider: "stripe",
        account: "acct_other",
        environment: "test",
        deliveryId: eventId,
      },
    });
  };
  expect((await webhook(checkoutEvent(eventId, session))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  expect(
    (await listAs(context, { collection: "payment_confirmation" })).items[0]?.doc.processingState,
  ).toBe("pending");
}, 20_000);

it("does not settle if the event identity changes consistently during provider verification", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  stripe.settings.beforeRetrieveSession = async () => {
    const events = await listAs(context, { collection: "payment_confirmation" });
    const event = events.items[0];
    if (!event) {
      throw new Error("Expected recorded event");
    }
    await commitDocument("payment_confirmation", event.id, {
      ...event.doc,
      stripeEventId: "evt_replaced",
      providerEventIdentity: {
        provider: "stripe",
        account: "acct_fixture",
        environment: "test",
        deliveryId: "evt_replaced",
      },
    });
  };
  expect((await webhook(checkoutEvent("evt_eventchanged", session))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("stores a scoped Stripe payment identity before initiating and attaches the returned session", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  let beforeRequest: unknown;
  stripe.settings.beforeCreateResponse = async () => {
    beforeRequest = (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .providerIdentity;
  };
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(beforeRequest).toEqual({
    provider: "stripe",
    account: "acct_fixture",
    environment: "test",
    reference: `tancommerce-${checkout.id}`,
  });
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc.providerIdentity).toEqual({
    provider: "stripe",
    account: "acct_fixture",
    environment: "test",
    reference: `tancommerce-${checkout.id}`,
    session: "cs_test_1",
  });
  expect(attempt?.doc).toMatchObject({
    stripeAccountId: "acct_fixture",
    stripeIdempotencyKey: `tancommerce-${checkout.id}`,
    stripeSessionId: "cs_test_1",
    published: false,
  });
  for (const token of [undefined, owner, otherShopper, staff]) {
    const direct = await op("get", {
      token,
      input: { collection: "checkout_attempt", id: checkout.id },
    });
    expect(await direct.json()).toEqual({ result: null });
    const listed = await op("list", { token, input: { collection: "checkout_attempt" } });
    expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });
  }
}, 20_000);

it("does not start a provider session when checkout identity persistence fails", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const storage = await getStorage();
  const transaction = storage.transaction.bind(storage);
  let failedPersistence = false;

  storage.transaction = (run) =>
    transaction(async (tx) => {
      const put = tx.putDocument.bind(tx);
      tx.putDocument = async (record, index) => {
        if (
          record.collection === "checkout_attempt" &&
          record.id === checkout.id &&
          record.doc.stripeAccountId === "acct_fixture"
        ) {
          failedPersistence = true;
          throw new Error("Injected checkout identity persistence failure");
        }
        return put(record, index);
      };
      return run(tx);
    });

  try {
    expect((await start(owner, checkout.id)).status).toBe(500);
  } finally {
    storage.transaction = transaction;
  }

  expect(failedPersistence).toBe(true);
  expect(stripe.creates).toHaveLength(0);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc.stripeAccountId).toBe("");

  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("backfills a legacy Stripe session without creating a second session", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  await commitDocument("checkout_attempt", checkout.id, {
    ...original?.doc,
    providerIdentity: null,
  });
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
  const migrated = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(migrated?.doc.providerIdentity).toEqual({
    provider: "stripe",
    account: "acct_fixture",
    environment: "test",
    reference: `tancommerce-${checkout.id}`,
    session: "cs_test_1",
  });
  expect(migrated?.doc).toMatchObject({
    stripeAccountId: "acct_fixture",
    stripeIdempotencyKey: `tancommerce-${checkout.id}`,
    stripeSessionId: "cs_test_1",
    stripeSessionOptions: original?.doc.stripeSessionOptions,
    reservationState: "held",
  });
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes concurrent legacy Stripe identity backfills on PostgreSQL",
  async () => {
    await setItem(owner, "sand", 1);
    const checkout = await confirmShopper(owner);
    const stripe = stripeFixture();
    expect((await start(owner, checkout.id)).status).toBe(200);
    const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
    if (!original) {
      throw new Error("missing legacy Stripe attempt");
    }
    await commitDocument("checkout_attempt", checkout.id, {
      ...original.doc,
      providerIdentity: null,
      providerReferenceKey: "",
      providerSessionKey: "",
    });

    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    let entered = 0;
    let releaseBoth: (() => void) | undefined;
    const bothEntered = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (entered < 2) {
          entered += 1;
          if (entered === 2) {
            releaseBoth?.();
          }
          await bothEntered;
        }
        return run(tx);
      });
    let results: Array<Response>;
    try {
      results = await Promise.all([start(owner, checkout.id), start(owner, checkout.id)]);
    } finally {
      storage.transaction = transaction;
    }
    expect(entered).toBe(2);
    expect(results.some(({ status }) => status === 200)).toBe(true);
    expect(results.every(({ status }) => status === 200 || status === 409)).toBe(true);
    expect(stripe.creates).toHaveLength(1);

    const migrated = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
    expect(migrated?.doc.providerIdentity).toMatchObject({
      provider: "stripe",
      account: "acct_fixture",
      environment: "test",
      reference: `tancommerce-${checkout.id}`,
      session: "cs_test_1",
    });
    expect(migrated?.doc).toMatchObject({
      stripeAccountId: original.doc.stripeAccountId,
      stripeIdempotencyKey: original.doc.stripeIdempotencyKey,
      stripeSessionId: original.doc.stripeSessionId,
      stripeSessionOptions: original.doc.stripeSessionOptions,
      reservationState: "held",
    });
    expect(migrated?.doc.providerReferenceKey).toBeTruthy();
    expect(migrated?.doc.providerSessionKey).toBeTruthy();
  },
  30_000,
);

it("backfills a legacy uncertain Stripe request and reuses its original key", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  stripe.settings.loseResponse = true;
  expect((await start(owner, checkout.id)).status).toBeGreaterThanOrEqual(400);
  const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(original?.doc.stripeSessionId).toBeFalsy();
  await commitDocument("checkout_attempt", checkout.id, {
    ...original?.doc,
    providerIdentity: null,
  });
  stripe.settings.loseResponse = false;
  const resumed = await start(owner, checkout.id);
  expect(resumed.status, JSON.stringify(await resumed.clone().json())).toBe(200);
  expect(stripe.created.size).toBe(1);
  expect(stripe.creates.map(({ key }) => key)).toEqual([
    `tancommerce-${checkout.id}`,
    `tancommerce-${checkout.id}`,
  ]);
  const migrated = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(migrated?.doc.providerIdentity).toMatchObject({
    provider: "stripe",
    account: "acct_fixture",
    environment: "test",
    reference: `tancommerce-${checkout.id}`,
    session: "cs_test_1",
  });
}, 20_000);

it("does not attach the same scoped Stripe session to two checkout attempts", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const first = await confirmShopper(owner);
  const second = await confirmShopper(otherShopper);
  const stripe = stripeFixture();
  stripe.settings.fixedSessionId = "cs_test_duplicate";
  expect((await start(owner, first.id)).status).toBe(200);
  expect((await start(otherShopper, second.id)).status).toBeGreaterThanOrEqual(400);
  const firstAttempt = await getAs(context, { collection: "checkout_attempt", id: first.id });
  const secondAttempt = await getAs(context, { collection: "checkout_attempt", id: second.id });
  expect(firstAttempt?.doc.stripeSessionId).toBe("cs_test_duplicate");
  expect(secondAttempt?.doc.stripeSessionId).toBeFalsy();
  expect(secondAttempt?.doc.reservationState).toBe("held");
}, 20_000);

it("keeps identical Stripe session references isolated across different accounts", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const first = await confirmShopper(owner);
  const second = await confirmShopper(otherShopper);
  const stripe = stripeFixture();
  stripe.settings.fixedSessionId = "cs_test_shared";
  expect((await start(owner, first.id)).status).toBe(200);
  stripe.settings.account = "acct_second";
  expect((await start(otherShopper, second.id)).status).toBe(200);
  const firstAttempt = await getAs(context, { collection: "checkout_attempt", id: first.id });
  const secondAttempt = await getAs(context, { collection: "checkout_attempt", id: second.id });
  expect(firstAttempt?.doc.stripeSessionId).toBe("cs_test_shared");
  expect(secondAttempt?.doc.stripeSessionId).toBe("cs_test_shared");
  expect(firstAttempt?.doc.providerSessionKey).not.toBe(secondAttempt?.doc.providerSessionKey);
}, 20_000);

it("does not attach a session already held by an unbackfilled legacy attempt", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const first = await confirmShopper(owner);
  const second = await confirmShopper(otherShopper);
  const stripe = stripeFixture();
  stripe.settings.fixedSessionId = "cs_test_legacy";
  expect((await start(owner, first.id)).status).toBe(200);
  const saved = await getAs(context, { collection: "checkout_attempt", id: first.id });
  await commitDocument("checkout_attempt", first.id, {
    ...saved?.doc,
    providerIdentity: null,
    providerSessionKey: "",
    providerReferenceKey: "",
  });
  expect((await start(otherShopper, second.id)).status).toBeGreaterThanOrEqual(400);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: first.id }))?.doc.stripeSessionId,
  ).toBe("cs_test_legacy");
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: second.id }))?.doc.stripeSessionId,
  ).toBeFalsy();
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes concurrent duplicate Stripe session claims on PostgreSQL",
  async () => {
    await setItem(owner, "sand", 1);
    await setItem(otherShopper, "slate", 1);
    const first = await confirmShopper(owner);
    const second = await confirmShopper(otherShopper);
    const stripe = stripeFixture();
    stripe.settings.fixedSessionId = "cs_test_concurrent";
    let arrivals = 0;
    let release: (() => void) | undefined;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    stripe.settings.beforeCreateResponse = async () => {
      arrivals += 1;
      if (arrivals === 2) {
        release?.();
      }
      await bothStarted;
    };
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    let checked = 0;
    let releaseChecks: (() => void) | undefined;
    const bothChecked = new Promise<void>((resolve) => {
      releaseChecks = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        const query = tx.queryDocuments.bind(tx);
        tx.queryDocuments = async (queryInput) => {
          const result = await query(queryInput);
          if (
            queryInput.where?.some(
              (clause) =>
                "field" in clause &&
                clause.field === "stripeSessionId" &&
                clause.value === "cs_test_concurrent",
            )
          ) {
            checked += 1;
            if (checked === 2) {
              releaseChecks?.();
            }
            await bothChecked;
          }
          return result;
        };
        return run(tx);
      });
    let responses: Array<Response>;
    try {
      responses = await Promise.all([start(owner, first.id), start(otherShopper, second.id)]);
    } finally {
      storage.transaction = transaction;
    }
    expect(arrivals).toBe(2);
    expect(checked).toBe(2);
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(responses.filter(({ status }) => status >= 400)).toHaveLength(1);
    const attempts = await Promise.all([
      getAs(context, { collection: "checkout_attempt", id: first.id }),
      getAs(context, { collection: "checkout_attempt", id: second.id }),
    ]);
    expect(
      attempts.filter((attempt) => attempt?.doc.stripeSessionId === "cs_test_concurrent"),
    ).toHaveLength(1);
    expect(attempts.filter((attempt) => !attempt?.doc.stripeSessionId)).toHaveLength(1);
    expect(attempts.every((attempt) => attempt?.doc.reservationState === "held")).toBe(true);
  },
  30_000,
);

it("does not initiate a request whose reference belongs to an unbackfilled legacy attempt", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const first = await confirmShopper(owner);
  const second = await confirmShopper(otherShopper);
  const previous = await getAs(context, { collection: "checkout_attempt", id: first.id });
  await commitDocument("checkout_attempt", first.id, {
    ...previous?.doc,
    stripeAccountId: "acct_fixture",
    stripeIdempotencyKey: `tancommerce-${second.id}`,
    stripeSessionOptions: {
      livemode: false,
      successUrl: "https://store.example.test/success",
      cancelUrl: "https://store.example.test/cancel",
    },
  });
  const stripe = stripeFixture();
  expect((await start(otherShopper, second.id)).status).toBeGreaterThanOrEqual(400);
  expect(stripe.creates).toHaveLength(0);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: second.id }))?.doc
      .stripeIdempotencyKey,
  ).toBeFalsy();
}, 20_000);

it("rejects a scoped identity that conflicts with a legacy Stripe session", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const firstStart = await start(owner, checkout.id);
  expect(firstStart.status, JSON.stringify(await firstStart.clone().json())).toBe(200);
  const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  await commitDocument("checkout_attempt", checkout.id, {
    ...original?.doc,
    providerIdentity: {
      provider: "stripe",
      account: "acct_other",
      environment: "test",
      reference: `tancommerce-${checkout.id}`,
      session: "cs_test_1",
    },
  });
  const response = await start(owner, checkout.id);
  expect(response.status).toBe(409);
  expect(stripe.creates).toHaveLength(1);
  expect(stripe.retrieved).toHaveLength(0);
  const saved = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(saved?.doc.providerIdentity).toMatchObject({ account: "acct_other" });
}, 20_000);

it("does not overwrite a conflicting uniqueness key while backfilling legacy identity", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  await commitDocument("checkout_attempt", checkout.id, {
    ...original?.doc,
    providerIdentity: null,
    providerReferenceKey: "conflicting-reference-key",
  });
  expect((await start(owner, checkout.id)).status).toBe(409);
  expect(stripe.retrieved).toHaveLength(0);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .providerReferenceKey,
  ).toBe("conflicting-reference-key");
  const unchanged = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(unchanged?.doc.providerIdentity).toBeNull();
  expect(unchanged?.doc.providerSessionKey).toBe(original?.doc.providerSessionKey);
  expect(unchanged?.doc).toMatchObject({
    stripeAccountId: original?.doc.stripeAccountId,
    stripeIdempotencyKey: original?.doc.stripeIdempotencyKey,
    stripeSessionId: original?.doc.stripeSessionId,
    stripeSessionOptions: original?.doc.stripeSessionOptions,
    reservationState: "held",
  });
}, 20_000);

it("does not settle a signed Stripe event when the stored provider identity conflicts", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const original = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  await commitDocument("checkout_attempt", checkout.id, {
    ...original?.doc,
    providerIdentity: {
      provider: "stripe",
      account: "acct_other",
      environment: "test",
      reference: `tancommerce-${checkout.id}`,
      session: "cs_test_1",
    },
  });
  expect((await webhook(checkoutEvent("evt_identityconflict", session))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("rechecks provider identity inside settlement after external verification", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  stripe.settings.beforeRetrieveSession = async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
    await commitDocument("checkout_attempt", checkout.id, {
      ...attempt?.doc,
      providerIdentity: {
        provider: "stripe",
        account: "acct_other",
        environment: "test",
        reference: `tancommerce-${checkout.id}`,
        session: "cs_test_1",
      },
    });
  };
  expect((await webhook(checkoutEvent("evt_identityrace", session))).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  const confirmations = await listAs(context, { collection: "payment_confirmation" });
  expect(confirmations.items).toHaveLength(1);
  expect(confirmations.items[0]?.doc.processingState).toBe("pending");
}, 20_000);

it("does not return a hosted URL when the provider identity changes during session retrieval", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  stripe.settings.beforeRetrieveSession = async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
    await commitDocument("checkout_attempt", checkout.id, {
      ...attempt?.doc,
      providerIdentity: {
        provider: "stripe",
        account: "acct_other",
        environment: "test",
        reference: `tancommerce-${checkout.id}`,
        session: "cs_test_1",
      },
    });
  };
  const response = await start(owner, checkout.id);
  expect(response.status).toBe(409);
  expect(await response.json()).not.toHaveProperty("result.url");
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("rejects cross-origin cookie-authenticated checkout confirmation without writing a reservation", async () => {
  await setItem(owner, "sand", 1);
  const quoteVersion = await getQuoteVersion(owner);
  const stripe = stripeFixture();
  const response = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    requestOrigin: "https://untrusted.example.test",
    input: { quoteVersion, requestId: randomUUID() },
  });
  expect(response.status).toBe(403);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect(stripe.fetchStripe).not.toHaveBeenCalled();
}, 20_000);

it("retries a throttled signed checkout event and settles the payment once", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const body = checkoutEvent("evt_throttled", session);
  const blocked = await webhook(body, body, { admit: () => ({ allowed: false }) });
  expect(blocked.status).toBe(503);
  expect((await listAs(context, { collection: "payment_confirmation" })).items).toHaveLength(0);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await webhook(body)).status).toBe(204);
  expect((await webhook(body)).status).toBe(204);
  expect((await listAs(context, { collection: "payment_confirmation" })).items).toHaveLength(1);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("sells untracked available variants without reducing stock alongside tracked variants", async () => {
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: false,
    stockStatus: "in_stock",
  });
  expect((await setItem(owner, "sand", 10)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_untracked", session))).status).toBe(204);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", fulfillmentStatus: "ready" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(3);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc.completedEffects).toContain("inventory:slate");
  expect(attempt?.doc.completedEffects).not.toContain("inventory:sand");
}, 20_000);

it("settles a checkout containing only untracked stock", async () => {
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: false,
    stockStatus: "in_stock",
  });
  expect((await setItem(owner, "sand", 5)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_untrackedonly", session))).status).toBe(204);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", fulfillmentStatus: "ready" },
  });
}, 20_000);

it("shows untracked availability separately and prevents buying an unavailable variant", async () => {
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    trackInventory: false,
    stockStatus: "out_of_stock",
  });
  const catalog = await readCatalog();
  expect(
    catalog.flatMap((product) => product.variants).find((item) => item.id === "sand")?.inStock,
  ).toBe(false);
  expect((await setItem(owner, "sand", 1)).status).toBe(409);
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: false,
    stockStatus: "in_stock",
  });
  expect(
    (await readCatalog()).flatMap((product) => product.variants).find((item) => item.id === "sand")
      ?.inStock,
  ).toBe(true);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
}, 20_000);

it("allows configured managed-stock backorders and records the unfulfilled line quantity", async () => {
  await writeVariant("sand", { inventory: 1, backorders: "notify" });
  expect((await setItem(owner, "sand", 3)).status).toBe(200);

  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc.stockReservations).toEqual([
    {
      variantId: "sand",
      reservedQuantity: 1,
      backorderedQuantity: 2,
      backorders: "notify",
    },
  ]);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    1,
  );

  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_managedbackorder", session))).status).toBe(204);

  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: {
      items: [{ variantId: "sand", quantity: 3, backorderedQuantity: 2 }],
      fulfillmentStatus: "ready",
    },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
}, 20_000);

it("keeps unconfigured managed stock backorders closed", async () => {
  await writeVariant("sand", { inventory: 0, backorders: "no" });

  expect(
    (
      await op("tancommerceSetCartItem", {
        token: owner,
        method: "POST",
        input: { variantId: "sand", quantity: 1, backorders: "allow" },
      })
    ).status,
  ).not.toBe(200);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
});

it("requires a fresh quote when the managed-stock backorder policy changes", async () => {
  await writeVariant("sand", { inventory: 0, backorders: "allow" });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const quoted = await getQuoteVersion(owner);
  await writeVariant("sand", { inventory: 0, backorders: "no" });

  expect((await confirm(owner, quoted, randomUUID())).status).toBe(409);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
});

it("serializes two checkouts for one unit without overselling and exposes the backorder to its shopper", async () => {
  await writeVariant("sand", { inventory: 1, backorders: "allow" });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(otherShopper, "sand", 1)).status).toBe(200);

  const checkouts = await Promise.all([confirmShopper(owner), confirmShopper(otherShopper)]);
  const reservations = await Promise.all(
    checkouts.map(({ id }) => getAs(context, { collection: "checkout_attempt", id })),
  );
  const stockReservations = reservations.flatMap((attempt) =>
    z
      .array(z.object({ reservedQuantity: z.int(), backorderedQuantity: z.int() }))
      .parse(attempt?.doc.stockReservations),
  );
  expect(
    stockReservations.reduce((total, reservation) => total + reservation.reservedQuantity, 0),
  ).toBe(1);
  expect(
    stockReservations.reduce((total, reservation) => total + reservation.backorderedQuantity, 0),
  ).toBe(1);

  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const startResponses = await Promise.all(
    checkouts.map(({ id }, index) => start(index === 0 ? owner : otherShopper, id)),
  );
  expect(startResponses.map(({ status }) => status)).toEqual([200, 200]);
  for (const [index, session] of [...stripe.created.values()].entries()) {
    stripe.capture(session);
    expect((await webhook(checkoutEvent(`evt_backorderconcurrent${index}`, session))).status).toBe(
      204,
    );
  }

  const orders = await Promise.all(
    checkouts.map(({ id }) => getAs(context, { collection: "order", id })),
  );
  expect(orders.every(Boolean)).toBe(true);
  const orderLines = orders.flatMap((order) =>
    z
      .array(
        z.object({ variantId: z.string(), backorderedQuantity: z.int().positive().optional() }),
      )
      .parse(order?.doc.items),
  );
  expect(orderLines.reduce((total, item) => total + (item.backorderedQuantity ?? 0), 0)).toBe(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );

  const backorderedIndex = orderLines.findIndex((item) => item.backorderedQuantity);
  expect(backorderedIndex).toBeGreaterThanOrEqual(0);
  const shopperToken = backorderedIndex === 0 ? owner : otherShopper;
  const orderId = checkouts[backorderedIndex]?.id;
  const customerOrder = await op("tancommerceGetMyOrder", {
    token: shopperToken,
    input: { orderId },
  });
  expect(customerOrder.status).toBe(200);
  expect(await customerOrder.json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }] },
  });
}, 20_000);

it("requires a fresh quote when inventory tracking changes", async () => {
  await setItem(owner, "sand", 1);
  const quote = await getQuoteVersion(owner);
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    trackInventory: false,
    stockStatus: "in_stock",
  });
  expect((await confirm(owner, quote, randomUUID())).status).toBe(409);
  expect((await confirm(owner, await getQuoteVersion(owner), randomUUID())).status).toBe(200);
}, 20_000);

it("counts existing holds when an untracked variant becomes tracked", async () => {
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    trackInventory: false,
    stockStatus: "in_stock",
  });
  expect((await setItem(owner, "sand", 3)).status).toBe(200);
  const first = await confirmShopper(owner);
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 4,
    trackInventory: true,
  });
  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect(
    (await confirm(otherShopper, await getQuoteVersion(otherShopper), randomUUID())).status,
  ).toBe(409);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, first.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_trackafterhold", session))).status).toBe(204);
  expect(await (await checkoutStatus(owner, first.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", fulfillmentStatus: "ready" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    1,
  );
}, 20_000);

it("resumes a previously created session that did not have a prefilled email", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const original = await start(owner, checkout.id);
  expect(original.status).toBe(200);
  const resumed = await startWithEmail({
    checkoutId: checkout.id,
    customerEmail: "shopper@example.com",
  });
  expect(resumed.status).toBe(200);
  expect(await resumed.json()).toEqual(await original.json());
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("prefills Stripe with the shopper email and preserves it across retries", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const input = { checkoutId: checkout.id, customerEmail: "shopper@example.com" };
  const first = await op("tancommerceStartCheckout", { token: owner, method: "POST", input });
  expect(first.status).toBe(200);
  expect(stripe.creates[0]?.form.get("customer_email")).toBe("shopper@example.com");
  const retry = await op("tancommerceStartCheckout", { token: owner, method: "POST", input });
  expect(retry.status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
  const changed = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { ...input, customerEmail: "other@example.com" },
  });
  expect(changed.status).toBe(409);
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("uses only the host-resolved Stripe Customer for saved cards and pins it across retries", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  resolveStripeCustomerId.mockResolvedValue("cus_owner");

  const input = { checkoutId: checkout.id, customerEmail: "shopper@example.com" };
  const first = await op("tancommerceStartCheckout", { token: owner, method: "POST", input });
  expect(first.status).toBe(200);
  expect(resolveStripeCustomerId).toHaveBeenCalledWith(
    expect.objectContaining({ owner: "shopper:first", request: expect.any(Request) }),
  );
  expect(stripe.creates[0]?.form.get("customer")).toBe("cus_owner");
  expect(stripe.creates[0]?.form.get("customer_email")).toBeNull();
  expect(
    stripe.creates[0]?.form.get("saved_payment_method_options[allow_redisplay_filters][0]"),
  ).toBe("always");
  expect(await first.json()).toMatchObject({ result: { checkoutId: checkout.id } });
  expect(JSON.stringify(await (await checkoutStatus(owner, checkout.id)).json())).not.toContain(
    "cus_owner",
  );

  resolveStripeCustomerId.mockClear();
  expect((await start(otherShopper, checkout.id)).status).toBe(404);
  expect(resolveStripeCustomerId).not.toHaveBeenCalled();

  resolveStripeCustomerId.mockResolvedValue("cus_owner");
  const retry = await op("tancommerceStartCheckout", { token: owner, method: "POST", input });
  expect(retry.status).toBe(200);
  expect(stripe.creates).toHaveLength(1);

  resolveStripeCustomerId.mockResolvedValue("cus_anothercustomer");
  const changedMapping = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input,
  });
  expect(changedMapping.status).toBe(409);
  expect(stripe.creates).toHaveLength(1);

  const callerSupplied = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { ...input, customerId: "cus_attacker" },
  });
  expect(callerSupplied.status).toBe(400);
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("keeps guests on email checkout and rejects an invalid host Customer mapping", async () => {
  const stripe = stripeFixture();
  resolveStripeCustomerId.mockImplementation(async ({ owner: shopper }) =>
    shopper === "shopper:second" ? "not-a-customer" : null,
  );

  await setItem(guest, "sand", 1);
  const guestCheckout = await confirmShopper(guest);
  const guestStart = await op("tancommerceStartCheckout", {
    token: guest,
    method: "POST",
    input: { checkoutId: guestCheckout.id, customerEmail: "guest@example.com" },
  });
  expect(guestStart.status).toBe(200);
  expect(stripe.creates[0]?.form.get("customer")).toBeNull();
  expect(stripe.creates[0]?.form.get("customer_email")).toBe("guest@example.com");
  expect(
    stripe.creates[0]?.form.get("saved_payment_method_options[allow_redisplay_filters][0]"),
  ).toBeNull();

  await setItem(otherShopper, "sand", 1);
  const accountCheckout = await confirmShopper(otherShopper);
  const invalidMapping = await op("tancommerceStartCheckout", {
    token: otherShopper,
    method: "POST",
    input: { checkoutId: accountCheckout.id, customerEmail: "shopper@example.com" },
  });
  expect(invalidMapping.status).not.toBe(200);
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("reuses the original email after an interrupted Stripe session creation", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const input = { checkoutId: checkout.id, customerEmail: "shopper@example.com" };
  expect((await startWithEmail({ ...input, customerEmail: "not an email" })).status).toBe(400);
  stripe.settings.loseResponse = true;
  expect((await startWithEmail(input)).status).toBe(500);
  stripe.settings.loseResponse = false;
  expect((await startWithEmail({ ...input, customerEmail: "other@example.com" })).status).toBe(409);
  expect((await startWithEmail(input)).status).toBe(200);
  expect(stripe.creates).toHaveLength(2);
  expect(stripe.creates.map(({ form }) => form.get("customer_email"))).toEqual([
    "shopper@example.com",
    "shopper@example.com",
  ]);
  expect(new Set(stripe.creates.map(({ key }) => key)).size).toBe(1);
}, 20_000);

it("uses the accepted payable amount and recovers the same Stripe Session after a lost response", async () => {
  setAdjustments({ shipping: 450, discount: 250, tax: 300 });
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  await writeVariant("sand", { priceCents: 8000 });
  setAdjustments(noAdjustments);
  const stripe = stripeFixture();
  expect((await start(undefined, checkout.id)).status).toBe(401);
  expect((await start(otherShopper, checkout.id)).status).toBe(404);
  const tampered = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, payableAmount: 1, currency: "EUR" },
  });
  expect(tampered.status).toBe(400);
  expect(stripe.fetchStripe).not.toHaveBeenCalled();

  stripe.settings.loseResponse = true;
  const lost = await start(owner, checkout.id);
  expect(lost.status).toBe(500);
  expect(await lost.json()).toMatchObject({
    error: { details: { reason: "STRIPE_SESSION_UNAVAILABLE" } },
  });
  expect(stripe.created.size).toBe(1);
  const pending = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(pending?.doc).toMatchObject({
    stripeAccountId: "acct_fixture",
    stripeIdempotencyKey: expect.any(String),
  });
  expect(pending?.doc.stripeSessionId).toBeFalsy();
  stripe.settings.loseResponse = false;
  const resumed = await start(owner, checkout.id);
  expect(resumed.status).toBe(200);
  const receipt = await resumed.json();
  expect(receipt).toEqual({
    result: { checkoutId: checkout.id, url: "https://checkout.stripe.com/c/pay/cs_test_1" },
  });
  expect(stripe.creates).toHaveLength(2);
  const [first, retry] = stripe.creates;
  expect(retry.key).toBe(first.key);
  expect(retry.form.toString()).toBe(first.form.toString());
  expect(first.form.get("line_items[0][price_data][unit_amount]")).toBe("5100");
  expect(first.form.get("line_items[0][price_data][currency]")).toBe("usd");
  expect(first.form.get("metadata[checkoutAttemptId]")).toBe(checkout.id);
  expect(first.form.get("adaptive_pricing[enabled]")).toBe("false");
  const persisted = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(persisted?.doc.stripeSessionId).toBe("cs_test_1");
  expect(persisted?.doc.expiresAt).toBe(Date.parse(checkout.expiresAt));
  expect(persisted?.doc.stripeSessionOptions).toMatchObject({
    expiresAt: Number(first.form.get("expires_at")) * 1000,
  });

  expect(await (await start(owner, checkout.id)).json()).toEqual(receipt);
  expect(stripe.creates).toHaveLength(2);
  expect(stripe.retrieved).toEqual(["cs_test_1"]);
  stripe.settings.account = "acct_different";
  expect((await start(owner, checkout.id)).status).toBe(409);
  expect(stripe.retrieved).toHaveLength(1);
  expect(stripe.created.size).toBe(1);
}, 20_000);

it("keeps one Session and holds the last unit until its stock reservation expires", async () => {
  await writeVariant("sand", { inventory: 1 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(otherShopper, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const [first, retry] = await Promise.all([start(owner, checkout.id), start(owner, checkout.id)]);
  const firstReceipt = await first.json();
  const retryReceipt = await retry.json();
  expect(firstReceipt).toMatchObject({ result: { checkoutId: checkout.id } });
  expect(retryReceipt).toEqual(firstReceipt);
  expect(first.status).toBe(200);
  expect(retry.status).toBe(200);
  expect(stripe.created.size).toBe(1);

  const stockHoldExpiry = Date.parse(checkout.expiresAt);
  const sessionExpiry = Number(stripe.creates[0].form.get("expires_at")) * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(sessionExpiry);
  try {
    const otherVersion = await getQuoteVersion(otherShopper);
    expect((await confirm(otherShopper, otherVersion, randomUUID())).status).toBe(409);
    clock.mockReturnValue(stockHoldExpiry);
    expect((await confirm(otherShopper, otherVersion, randomUUID())).status).toBe(200);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("requires a fresh payable review for a legacy merchandise-only hold", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const record = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  const legacyQuote = z
    .object({
      version: z.hash("sha256"),
      currency: z.string(),
      subtotal: z.int(),
      items: z.array(z.object({ variantId: z.string(), quantity: z.int() })),
    })
    .parse(record?.doc.quote);
  await commitDocument("checkout_attempt", checkout.id, { ...record?.doc, quote: legacyQuote });
  const stripe = stripeFixture();
  const response = await start(owner, checkout.id);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { details: { reason: "REVIEW_REQUIRED" } },
  });
  expect(stripe.fetchStripe).not.toHaveBeenCalled();
  const saved = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(saved?.doc.expiresAt).toBe(Date.parse(checkout.expiresAt));
}, 20_000);

it("records one verified early webhook and rechecks it after Stripe's Session ID is saved", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  let verifiedBody = "";
  stripe.settings.beforeCreateResponse = async (session) => {
    verifiedBody = checkoutEvent("evt_early", session);
    const invalid = await webhook(verifiedBody.replaceAll("  ", ""), verifiedBody);
    expect(invalid.status).toBe(400);
    expect((await listAs(context, { collection: "payment_confirmation" })).items).toHaveLength(0);

    const deliveries = await Promise.all([webhook(verifiedBody), webhook(verifiedBody)]);
    expect(deliveries.map(({ status }) => status)).toEqual([503, 503]);
    const { items } = await listAs(context, { collection: "payment_confirmation" });
    expect(items).toHaveLength(1);
    expect(items[0]?.doc).toMatchObject({
      published: false,
      stripeEventId: "evt_early",
      checkoutAttemptId: checkout.id,
      stripeAccountId: "acct_fixture",
      stripeSessionId: "cs_test_1",
      stripePaymentIntentId: "pi_cs_test_1",
      amount: 2300,
      currency: "USD",
      outcome: "paid",
      processingState: "awaiting_session",
    });
    expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
    const replay = await op("tancommerceRetryPaymentConfirmation", {
      token: staff,
      method: "POST",
      input: { confirmationId: items[0].id },
    });
    expect(await replay.json()).toMatchObject({ result: { processingState: "awaiting_session" } });
    stripe.capture(session);
  };

  const startResponse = await start(owner, checkout.id);
  expect(startResponse.status).toBe(409);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", fulfillmentStatus: "ready" },
  });
  const { items } = await listAs(context, { collection: "payment_confirmation" });
  expect(items).toHaveLength(1);
  expect(items[0]?.doc.processingState).toBe("processed");
  expect((await webhook(verifiedBody)).status).toBe(204);
  const replayed = await getAs(context, { collection: "payment_confirmation", id: items[0].id });
  expect(replayed?.doc._revision).toBe(items[0].doc._revision);
  const exposed = await op("get", {
    input: { collection: "payment_confirmation", id: items[0].id },
  });
  expect(await exposed.json()).toEqual({ result: null });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("ignores verified Checkout events whose account, Session, amount or currency disagrees", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  const mismatchedSession = checkoutEvent("evt_wrongsession", { ...session, id: "cs_test_2" });
  const mismatchedAmount = checkoutEvent("evt_wrongtotal", { ...session, amount_total: 1 });
  const mismatchedCurrency = checkoutEvent("evt_wrongcurrency", {
    ...session,
    currency: "eur",
  });
  for (const body of [mismatchedSession, mismatchedAmount, mismatchedCurrency]) {
    expect((await webhook(body)).status).toBe(204);
  }
  stripe.settings.account = "acct_different";
  expect((await webhook(checkoutEvent("evt_wrongaccount", session))).status).toBe(204);
  const { items } = await listAs(context, { collection: "payment_confirmation" });
  expect(items.map(({ doc }) => doc.processingState)).toEqual([
    "ignored",
    "ignored",
    "ignored",
    "ignored",
  ]);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("settles the first verified paid delivery using the confirmed order lines", async () => {
  await setItem(owner, "sand", 2);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({ stripeSessionId: session.id });
  stripe.capture(session);

  const eventCreated = Math.ceil(Date.now() / 1000);
  const body = JSON.stringify({
    ...z
      .record(z.string(), z.json())
      .parse(JSON.parse(checkoutEvent("evt_firstdelivery", session))),
    created: eventCreated,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime((eventCreated + 60) * 1000);
    expect((await webhook(body)).status).toBe(204);
    vi.setSystemTime((eventCreated + 120) * 1000);
    expect((await webhook(body)).status).toBe(204);
  } finally {
    vi.useRealTimers();
  }
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  const orders = await listAs(context, { collection: "order" });
  expect(orders.items).toHaveLength(1);
  expect(orders.items[0]?.doc.placedAt).toBe(attempt?.doc.placedAt);
  const paidAt = z.iso.datetime().parse(orders.items[0]?.doc.paidAt);
  expect(paidAt).toBe(new Date(eventCreated * 1000).toISOString());
  expect((await getAs(context, { collection: "order", id: checkout.id }))?.doc.paidAt).toBe(paidAt);
  expect(orders.items[0]?.doc).toMatchObject({
    checkoutAttemptId: checkout.id,
    stripePaymentIntentId: "pi_cs_test_1",
    amount: 4600,
    currency: "USD",
    paymentStatus: "paid",
    published: false,
    items: [expect.objectContaining({ variantId: "sand", quantity: 2, unitAmount: 2300 })],
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    2,
  );
}, 20_000);

it("retains line and shipping tax allocations in the paid order pricing snapshot", async () => {
  const taxBreakdown = {
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxes: [{ rateId: "standard-us", amount: 230 }],
        taxAmount: 230,
        grossAmount: 2530,
      },
    ],
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: 230,
  };
  setAdjustments({ shipping: 0, discount: 0, tax: 230, taxBreakdown });
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);

  expect((await webhook(checkoutEvent("evt_taxbreakdown", session))).status).toBe(204);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({ paymentStatus: "paid" });
  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    amount: 2530,
    pricingSnapshot: { adjustments: { tax: 230, taxBreakdown } },
  });
}, 20_000);

it("retains subtotal-rounded tax allocation in the paid order pricing snapshot", async () => {
  await writeVariant("sand", { priceCents: 3 });
  await writeVariant("slate", { priceCents: 3 });
  const taxBreakdown = calculateCheckoutTax({
    items: [
      { variantId: "sand", lineSubtotal: 3, taxStatus: "taxable", taxClass: "" },
      { variantId: "slate", lineSubtotal: 3, taxStatus: "taxable", taxClass: "" },
    ],
    taxClassSlugs: [],
    rates: [{ id: "standard-us", country: "US", priority: 1, rateBps: 1000 }],
    destination: { country: "US" },
    priceBasis: "exclusive",
    rounding: "subtotal",
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });
  setAdjustments({ shipping: 0, discount: 0, tax: taxBreakdown.taxAmount, taxBreakdown });
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  if (!session) {
    throw new Error("Stripe checkout session was not created.");
  }
  stripe.capture(session);

  expect((await webhook(checkoutEvent("evt_subtotalroundedtax", session))).status).toBe(204);
  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    amount: 7,
    pricingSnapshot: { adjustments: { tax: 1, taxBreakdown } },
  });
}, 20_000);

it("charges inclusive product prices once and preserves tax details through paid settlement", async () => {
  const taxBreakdown = {
    priceBasis: "inclusive" as const,
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2091,
        taxes: [{ rateId: "standard-us", amount: 209 }],
        taxAmount: 209,
        grossAmount: 2300,
      },
    ],
    shipping: {
      taxClass: "",
      amount: 500,
      netAmount: 500,
      taxes: [{ rateId: "standard-us", amount: 50 }],
      taxAmount: 50,
      grossAmount: 550,
    },
    taxAmount: 259,
  };
  setAdjustments({ shipping: 500, discount: 0, tax: 259, taxBreakdown });
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  expect(session?.amount_total).toBe(2850);
  if (!session) {
    throw new Error("Stripe checkout session was not created.");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_inclusivetax", session))).status).toBe(204);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", orderId: checkout.id },
  });
  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: {
      amount: 2850,
      pricingSnapshot: {
        adjustments: { shipping: 500, tax: 259, taxBreakdown },
        payableAmount: 2850,
      },
    },
  });
}, 20_000);

it("creates one private order and decrements stock once across concurrent paid deliveries", async () => {
  await setItem(owner, "sand", 2);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "pending", orderId: null, fulfillmentStatus: null },
  });
  const [session] = stripe.created.values();
  stripe.capture(session);
  const first = checkoutEvent("evt_paidfirst", session);
  const alternate = checkoutEvent(
    "evt_paidalternate",
    session,
    "checkout.session.async_payment_succeeded",
  );
  const results = await Promise.all([webhook(first), webhook(first), webhook(alternate)]);
  expect(results.map(({ status }) => status)).toEqual([204, 204, 204]);

  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    checkoutAttemptId: checkout.id,
    stripePaymentIntentId: "pi_cs_test_1",
    amount: 6900,
    currency: "USD",
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    published: false,
  });
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    2,
  );
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(3);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(attempt?.doc).toMatchObject({
    paymentStatus: "paid",
    reservationState: "consumed",
    completedEffects: expect.arrayContaining([
      "payment",
      "order",
      "reservation",
      "inventory:sand",
      "inventory:slate",
    ]),
  });
  expect(await listPending()).toHaveLength(0);

  const paidStatus = {
    result: {
      checkoutId: checkout.id,
      paymentStatus: "paid",
      orderId: checkout.id,
      fulfillmentStatus: "ready",
    },
  };
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toEqual(paidStatus);
  expect(await (await checkoutStatus(staff, checkout.id)).json()).toEqual(paidStatus);
  expect((await checkoutStatus(otherShopper, checkout.id)).status).toBe(404);
  expect((await checkoutStatus(undefined, checkout.id)).status).toBe(401);
  for (const token of [undefined, otherShopper, owner, staff]) {
    const read = await op("get", {
      token,
      mode: "edit",
      input: { collection: "order", id: checkout.id },
    });
    expect(await read.json()).toEqual({ result: null });
    const list = await op("list", { token, mode: "edit", input: { collection: "order" } });
    expect(await list.json()).toMatchObject({ result: { items: [], total: 0 } });
  }
  for (const token of [undefined, otherShopper, owner, staff]) {
    const edit = await op("save", {
      token,
      method: "POST",
      input: {
        collection: "order",
        id: checkout.id,
        doc: { amount: 1, published: true },
        publish: true,
      },
    });
    expect(edit.status).toBe(token === staff ? 403 : 401);
  }
  expect(await getAs(context, { collection: "order", id: checkout.id })).toEqual(order);
  const staleFailure = checkoutEvent(
    "evt_stalefailure",
    session,
    "checkout.session.async_payment_failed",
    false,
  );
  expect((await webhook(staleFailure)).status).toBe(204);
  expect(await getAs(context, { collection: "order", id: checkout.id })).toEqual(order);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toEqual(paidStatus);
}, 20_000);

it("keeps missing capture evidence retryable and ignores incorrect captured money", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session, { amount_received: undefined });
  const missing = checkoutEvent("evt_missingcapture", session);
  expect((await webhook(missing)).status).toBe(503);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("requires reconciliation"),
    expect.objectContaining({
      checkoutAttemptId: checkout.id,
      reason: "capture_unavailable",
      expectedAmount: 2300,
    }),
  );
  for (const [id, amount_received, currency] of [
    ["evt_underpaid", 2299, "usd"],
    ["evt_overpaid", 2301, "usd"],
    ["evt_wrongcapturecurrency", 2300, "eur"],
  ] as const) {
    stripe.capture(session, { amount_received, currency });
    expect((await webhook(checkoutEvent(id, session))).status).toBe(204);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("requires reconciliation"),
      expect.objectContaining({
        stripeEventId: id,
        reason: "capture_mismatch",
        expectedAmount: 2300,
        expectedCurrency: "USD",
        observedAmount: amount_received,
        observedCurrency: currency,
      }),
    );
  }
  const recoveryList = await op("tancommerceListCheckoutRecovery", {
    token: staff,
    input: { kind: "payment" },
  });
  expect(await recoveryList.json()).toMatchObject({
    result: {
      items: expect.arrayContaining([
        expect.objectContaining({
          checkoutId: checkout.id,
          stripeEventId: "evt_underpaid",
          diagnosticCode: "payment_mismatch",
          expectedAmount: 2300,
          observedAmount: 2299,
          observedCurrency: "usd",
        }),
        expect.objectContaining({
          checkoutId: checkout.id,
          stripeEventId: "evt_missingcapture",
          diagnosticCode: "missing_evidence",
        }),
      ]),
    },
  });
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "pending" },
  });
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  stripe.capture(session);
  expect((await webhook(missing)).status).toBe(204);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
}, 20_000);

it("releases an unpaid hold after definitive failure and keeps pending payments reserved", async () => {
  await writeVariant("sand", { inventory: 1 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({ stripeSessionId: session.id });
  const version = await getQuoteVersion(otherShopper);
  expect(
    (
      await webhook(
        checkoutEvent("evt_retryablefailure", session, "payment_intent.payment_failed", false),
      )
    ).status,
  ).toBe(204);
  const pending = await webhook(
    checkoutEvent("evt_pending", session, "checkout.session.completed", false),
  );
  expect(pending.status).toBe(204);
  expect((await listAs(context, { collection: "cart" })).items.map(({ doc }) => doc.items)).toEqual(
    expect.arrayContaining([
      expect.arrayContaining([expect.objectContaining({ variantId: "sand", quantity: 1 })]),
    ]),
  );
  expect((await confirm(otherShopper, version, randomUUID())).status).toBe(409);
  session.status = "complete";
  const failure = checkoutEvent(
    "evt_declined",
    session,
    "checkout.session.async_payment_failed",
    false,
  );
  expect((await webhook(failure)).status).toBe(204);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "failed", orderId: null, fulfillmentStatus: null },
  });
  expect((await listAs(context, { collection: "cart" })).items.map(({ doc }) => doc.items)).toEqual(
    expect.arrayContaining([
      expect.arrayContaining([expect.objectContaining({ variantId: "sand", quantity: 1 })]),
    ]),
  );
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({ paymentStatus: "failed", reservationState: "released" });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    1,
  );
  const next = await confirmShopper(otherShopper);
  expect((await webhook(failure)).status).toBe(204);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: next.id }))?.doc.reservationState,
  ).toBe("held");
}, 20_000);

it("records a paid fulfillment exception without decrementing any line after a staff stock reduction", async () => {
  await setItem(owner, "sand", 2);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const stockEdit = await op("save", {
    token: staff,
    method: "POST",
    input: {
      collection: "product_variant",
      id: "slate",
      doc: { ...variant, sku: "SLATE", inventory: 0 },
      publish: true,
    },
  });
  expect(stockEdit.status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_shortstock", session))).status).toBe(204);
  expect(await (await checkoutStatus(staff, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "paid", orderId: checkout.id, fulfillmentStatus: "exception" },
  });
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({
    reservationState: "released",
    releaseReason: "stock_unavailable",
    completedEffects: ["payment", "order", "reservation"],
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(0);
}, 20_000);

it("records a late payment as a backorder without taking another shopper's last-unit reservation", async () => {
  await writeVariant("sand", { inventory: 1, backorders: "allow" });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const original = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stockHoldExpiry = Date.parse(original.expiresAt);
  const clock = vi.spyOn(Date, "now").mockReturnValue(stockHoldExpiry - 10 * 60_000);
  try {
    expect((await start(owner, original.id)).status).toBe(200);
    const [session] = stripe.created.values();
    expect(session.expires_at * 1000).toBeGreaterThan(stockHoldExpiry);
    clock.mockReturnValue(stockHoldExpiry);
    const other = await confirmShopper(otherShopper);
    stripe.capture(session);
    expect((await webhook(checkoutEvent("evt_latepaid", session))).status).toBe(204);
    expect(await (await checkoutStatus(owner, original.id)).json()).toMatchObject({
      result: { paymentStatus: "paid", fulfillmentStatus: "ready" },
    });
    expect(await getAs(context, { collection: "order", id: original.id })).toMatchObject({
      doc: { items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }] },
    });
    expect(
      (await getAs(context, { collection: "checkout_attempt", id: other.id }))?.doc
        .reservationState,
    ).toBe("held");
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(1);
    expect((await start(otherShopper, other.id)).status).toBe(200);
    const secondSession = [...stripe.created.values()][1];
    if (!secondSession) {
      throw new Error("The second Stripe checkout session was not created.");
    }
    stripe.capture(secondSession);
    expect((await webhook(checkoutEvent("evt_latepaidother", secondSession))).status).toBe(204);
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(0);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("rolls back an interrupted inventory transaction and applies each effect on retry", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  await saveDraft("product_variant", "slate", { ...variant, sku: "DRAFTSLATE" });
  const paid = checkoutEvent("evt_interrupted", session);
  expect((await webhook(paid)).status).toBe(503);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
  expect(
    (await listAs(context, { collection: "payment_confirmation" })).items[0]?.doc.processingState,
  ).toBe("pending");
  expect(
    (await getAs(context, { collection: "product_variant", id: "sand", staged: false }))?.doc
      .inventory,
  ).toBe(4);
  expect(await discardDraft("product_variant", "slate")).toBe(true);
  expect((await webhook(paid)).status).toBe(204);
  expect((await webhook(paid)).status).toBe(204);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  for (const id of ["sand", "slate"]) {
    expect((await getAs(context, { collection: "product_variant", id }))?.doc.inventory).toBe(3);
  }
}, 20_000);

it("rolls back each durable settlement write if the transaction is interrupted afterward", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  stripe.capture(session);
  const body = checkoutEvent("evt_effects", session);
  const storage = await getStorage();
  const transaction = storage.transaction.bind(storage);
  const checkpoints = [
    ["product_variant", "sand"],
    ["product_variant", "slate"],
    ["order", checkout.id],
    ["checkout_attempt", checkout.id],
    ["payment_confirmation", undefined],
  ];
  for (const [collection, id] of checkpoints) {
    let interrupted = false;
    storage.transaction = (run) =>
      transaction(async (tx) => {
        const put = tx.putDocument.bind(tx);
        tx.putDocument = async (record, index) => {
          await put(record, index);
          if (
            record.collection === collection &&
            (id ? record.id === id : record.doc.processingState === "processed")
          ) {
            interrupted = true;
            throw new Error("Interrupted after the durable write");
          }
        };
        return run(tx);
      });
    try {
      expect((await webhook(body)).status).toBe(503);
    } finally {
      storage.transaction = transaction;
    }
    expect(interrupted).toBe(true);
    expect((await listAs(context, { collection: "order" })).items).toHaveLength(0);
    expect(
      (await listAs(context, { collection: "payment_confirmation" })).items[0]?.doc.processingState,
    ).toBe("pending");
    expect(
      (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
    ).toMatchObject({
      paymentStatus: "pending",
      reservationState: "held",
    });
    for (const variantId of ["sand", "slate"]) {
      expect(
        (await getAs(context, { collection: "product_variant", id: variantId }))?.doc.inventory,
      ).toBe(4);
    }
  }
  expect((await webhook(body)).status).toBe(204);
  expect((await webhook(body)).status).toBe(204);
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  for (const variantId of ["sand", "slate"]) {
    expect(
      (await getAs(context, { collection: "product_variant", id: variantId }))?.doc.inventory,
    ).toBe(3);
  }
}, 20_000);

it("replays and settles an already-confirmed checkout after its product becomes external", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const first = await confirm(owner, version, requestId);
  expect(first.status).toBe(200);
  const checkout = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await first.json()).result;
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    published: true,
  });
  const replay = await confirm(owner, version, requestId);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ result: { id: checkout.id } });
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_externalafterconfirmation", session))).status).toBe(204);
  const events = (await listAs(context, { collection: "payment_confirmation" })).items;
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect({ events: events.map(({ doc }) => doc), attempt: attempt?.doc }).toMatchObject({
    events: [{ processingState: "processed" }],
  });
  expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 30_000);

it.each(["unchanged", "changed"] as const)(
  "preserves the shopper's %s cart correctly after a captured payment",
  async (change) => {
    expect((await setItem(owner, "sand", 1)).status).toBe(200);
    const checkout = await confirmShopper(owner);
    const stripe = stripeFixture();
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
    expect((await start(owner, checkout.id)).status).toBe(200);
    const [session] = stripe.created.values();
    if (!session) {
      throw new Error("Expected a checkout session.");
    }
    let editStatus = 200;
    if (change === "changed") {
      editStatus = (await setItem(owner, "slate", 1)).status;
    }
    expect(editStatus).toBe(200);
    stripe.capture(session);
    expect((await webhook(checkoutEvent("evt_cartcompletion", session))).status).toBe(204);
    expect(
      (await getAs(context, { collection: "order", id: checkout.id }))?.doc.paymentStatus,
    ).toBe("paid");
    const carts = (await listAs(context, { collection: "cart" })).items;
    expect(carts).toHaveLength(1);
    expect(carts[0]?.doc.items).toEqual(
      change === "unchanged"
        ? []
        : expect.arrayContaining([
            expect.objectContaining({ variantId: "sand", quantity: 1 }),
            expect.objectContaining({ variantId: "slate", quantity: 1 }),
          ]),
    );
    let nextCartStatus = 200;
    if (change === "unchanged") {
      nextCartStatus = (await setItem(owner, "slate", 1)).status;
    }
    expect(nextCartStatus).toBe(200);
    expect((await webhook(checkoutEvent("evt_cartcompletion", session))).status).toBe(204);
    expect((await listAs(context, { collection: "cart" })).items[0]?.doc.items).toMatchObject(
      change === "unchanged"
        ? [{ variantId: "slate", quantity: 1 }]
        : [
            { variantId: "sand", quantity: 1 },
            { variantId: "slate", quantity: 1 },
          ],
    );
  },
  20_000,
);

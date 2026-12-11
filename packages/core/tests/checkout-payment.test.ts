import { randomUUID } from "node:crypto";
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
import {
  owner,
  otherShopper,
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
} from "./checkout-fixture.ts";

function startWithEmail(input: { checkoutId: string; customerEmail: string }) {
  return op("tancommerceStartCheckout", { token: owner, method: "POST", input });
}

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
  expect(persisted?.doc.expiresAt).toBe(Number(first.form.get("expires_at")) * 1000);

  expect(await (await start(owner, checkout.id)).json()).toEqual(receipt);
  expect(stripe.creates).toHaveLength(2);
  expect(stripe.retrieved).toEqual(["cs_test_1"]);
  stripe.settings.account = "acct_different";
  expect((await start(owner, checkout.id)).status).toBe(409);
  expect(stripe.retrieved).toHaveLength(1);
  expect(stripe.created.size).toBe(1);
}, 20_000);

it("keeps one Session for concurrent starts and holds the last unit until that Session expires", async () => {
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

  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(checkout.expiresAt));
  try {
    const otherVersion = await getQuoteVersion(otherShopper);
    expect((await confirm(otherShopper, otherVersion, randomUUID())).status).toBe(409);
    const sessionExpiry = Number(stripe.creates[0].form.get("expires_at")) * 1000;
    clock.mockReturnValue(sessionExpiry);
    const calls = stripe.fetchStripe.mock.calls.length;
    const expired = await start(owner, checkout.id);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({
      error: { details: { reason: "RESERVATION_EXPIRED" } },
    });
    expect(stripe.fetchStripe.mock.calls).toHaveLength(calls);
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

  expect((await webhook(checkoutEvent("evt_firstdelivery", session))).status).toBe(204);
  const orders = await listAs(context, { collection: "order" });
  expect(orders.items).toHaveLength(1);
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
  for (const token of [undefined, otherShopper, owner]) {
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

it("records a late payment without taking another shopper's last-unit reservation", async () => {
  await writeVariant("sand", { inventory: 1 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const original = await confirmShopper(owner);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, original.id)).status).toBe(200);
  const [session] = stripe.created.values();
  const clock = vi.spyOn(Date, "now").mockReturnValue(session.expires_at * 1000);
  try {
    const other = await confirmShopper(otherShopper);
    stripe.capture(session);
    expect((await webhook(checkoutEvent("evt_latepaid", session))).status).toBe(204);
    expect(await (await checkoutStatus(owner, original.id)).json()).toMatchObject({
      result: { paymentStatus: "paid", fulfillmentStatus: "exception" },
    });
    expect(
      (await getAs(context, { collection: "checkout_attempt", id: other.id }))?.doc
        .reservationState,
    ).toBe("held");
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(1);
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

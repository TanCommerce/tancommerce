import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createStorefrontStripeBilling,
  createStripeBillingReconciler,
  readStorefrontStripeRenewal,
  setStorefrontStripeCancellation,
  startStorefrontStripeSubscription,
} from "../src/stripe-billing-store.ts";
import "./checkout-fixture.ts";

afterEach(() => vi.unstubAllGlobals());

const prorationModes = [undefined, "create_prorations", "always_invoice"] as const;
it.each(prorationModes)("verifies owned renewal with %s proration", async (proration) => {
  const signupId = randomUUID();
  const scope = { account: "acct_fixture", livemode: false };
  const currentPrice = {
    id: "price_fixture",
    active: true,
    livemode: false,
    currency: "usd",
    unit_amount: 1200,
    billing_scheme: "per_unit",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
  };
  const nextPrice = { ...currentPrice, id: "price_next", unit_amount: 1800 };
  const annualPrice = {
    ...currentPrice,
    id: "price_annual",
    unit_amount: 20_000,
    recurring: { ...currentPrice.recurring, interval: "year" },
  };
  const pendingItem = { id: "si_fixture", quantity: 3, price: currentPrice };
  const subscription = {
    id: "sub_fixture",
    livemode: false,
    customer: "cus_fixture",
    metadata: { tancommerceSignup: signupId },
    items: { has_more: false, data: [{ id: "si_fixture", quantity: 2, price: currentPrice }] },
    status: "active",
    start_date: 1_800_000_000,
    cancel_at_period_end: false,
    latest_invoice: "in_fixture",
    pending_update: null as { subscription_items: Array<typeof pendingItem> } | null,
  };
  const preview = vi.fn(() =>
    Response.json({
      livemode: false,
      currency: "usd",
      amount_due: 1234,
      customer: "cus_fixture",
      parent: { subscription_details: { subscription: "sub_fixture" } },
    }),
  );
  const deletes: Array<URLSearchParams> = [];
  const updates: Array<{ body: URLSearchParams; key: string | null }> = [];
  let rejectImmediatePayment = false;
  const invoice = {
    number: "INV-100",
    created: 1_800_000_000,
    livemode: false,
    customer: "cus_fixture",
    parent: { subscription_details: { subscription: "sub_fixture" } },
    status: "paid",
    total: 1200,
    currency: "usd",
    hosted_invoice_url: "https://invoice.stripe.com/i/test",
  };
  const invoices = vi.fn(() =>
    Response.json({
      has_more: true,
      data: [
        invoice,
        { ...invoice, customer: "cus_other" },
        { ...invoice, status: "draft" },
        { ...invoice, hosted_invoice_url: "https://example.test/invoice" },
      ],
    }),
  );
  let pendingInvoiceCustomer = subscription.customer;
  const fetch = vi.fn<typeof globalThis.fetch>(async (request, options) => {
    const { pathname: path, searchParams } = new URL(String(request));
    if (path === "/v1/prices/price_fixture") {
      return Response.json(currentPrice);
    }
    if (path === "/v1/invoices/in_fixture") {
      return Response.json({
        ...invoice,
        id: subscription.latest_invoice,
        customer: pendingInvoiceCustomer,
        status: "open",
        billing_reason: "subscription_update",
      });
    }
    if (path === "/v1/prices/price_next") {
      return Response.json(nextPrice);
    }
    if (path === "/v1/prices/price_annual") {
      return Response.json(annualPrice);
    }
    if (path === "/v1/account") {
      return Response.json({ id: scope.account });
    }
    if (path === "/v1/invoices") {
      return invoices();
    }
    if (path === "/v1/invoices/create_preview") {
      return preview();
    }
    if (path === "/v1/subscriptions") {
      return Response.json({
        has_more: !searchParams.has("starting_after"),
        data:
          searchParams.get("starting_after") === "sub_unbound"
            ? [subscription]
            : [subscription, { ...subscription, id: "sub_unbound" }],
      });
    }
    if (path === "/v1/checkout/sessions") {
      return Response.json({
        id: "cs_test_fixture",
        url: "https://checkout.stripe.com/c/pay/fixture",
      });
    }
    if (path === "/v1/subscriptions/sub_fixture") {
      if (options?.method === "DELETE") {
        deletes.push(new URL(String(request)).searchParams);
        subscription.status = "canceled";
      }
      if (options?.method === "POST") {
        const body = new URLSearchParams(String(options.body));
        updates.push({ body, key: new Headers(options.headers).get("idempotency-key") });
        if (rejectImmediatePayment && body.get("payment_behavior") === "error_if_incomplete") {
          return Response.json(
            { error: { type: "card_error", code: "card_declined", message: "Card declined" } },
            { status: 402 },
          );
        }
        subscription.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
        if (body.get("payment_behavior") === "pending_if_incomplete") {
          subscription.pending_update = { subscription_items: [pendingItem] };
          return Response.json(subscription);
        }
        const requestedPrice = [nextPrice, annualPrice].find(
          ({ id }) => body.get("items[0][price]") === id,
        );
        if (requestedPrice) {
          subscription.items.data[0] = {
            id: "si_fixture",
            quantity: Number(body.get("items[0][quantity]")),
            price: requestedPrice,
          };
        }
      }
      return Response.json(subscription);
    }
    return Response.json({}, { status: 404 });
  });
  const stripe = new Stripe("sk_test_fixture", {
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  await startStorefrontStripeSubscription(stripe, scope, {
    owner: "shopper",
    customerId: "cus_fixture",
    priceId: "price_fixture",
    email: "billing@example.test",
    successUrl: "https://store.example.test/account/subscription",
    cancelUrl: "https://store.example.test/account/subscription",
    requestId: signupId,
  });
  const notice = await stripe.subscriptions.retrieve(subscription.id);
  await createStripeBillingReconciler(stripe, scope)(notice);
  const input = {
    owner: "shopper",
    customerId: "cus_fixture",
    signupId,
    requestId: randomUUID(),
    cancel: true,
  };
  vi.stubGlobal("fetch", fetch);
  const billing = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
  });
  const current = await billing.listShopperSubscriptions("shopper", "cus_fixture");
  expect(current).toMatchObject({
    hasMore: true,
    subscriptions: [{ signupId, status: "active", startedAt: subscription.start_date }],
  });
  if (!current.nextCursor) {
    throw new Error("Expected a cursor for the next Stripe page.");
  }
  expect(JSON.stringify(current)).not.toContain("sub_unbound");
  expect(Buffer.from(current.nextCursor, "base64url").includes("sub_unbound")).toBe(false);
  await expect(
    billing.listShopperSubscriptions("shopper", "cus_fixture", false, current.nextCursor),
  ).resolves.toEqual({
    hasMore: false,
    subscriptions: [{ signupId, status: "active", startedAt: subscription.start_date }],
  });
  await expect(billing.listShopperSubscriptions("other", "cus_fixture")).resolves.toMatchObject({
    hasMore: true,
    subscriptions: [],
  });
  await expect(
    billing.listShopperSubscriptions("other", "cus_fixture", false, current.nextCursor),
  ).rejects.toThrow("page is unavailable");
  await expect(
    billing.listShopperSubscriptions("shopper", "cus_fixture", true, current.nextCursor),
  ).rejects.toThrow("page is unavailable");
  const tampered = (current.nextCursor[0] === "A" ? "B" : "A") + current.nextCursor.slice(1);
  await expect(
    billing.listShopperSubscriptions("shopper", "cus_fixture", false, tampered),
  ).rejects.toThrow("page is unavailable");
  const listRequests = fetch.mock.calls
    .map(([request]) => new URL(String(request)))
    .filter((request) => request.pathname === "/v1/subscriptions");
  expect(listRequests.map(({ searchParams }) => Object.fromEntries(searchParams))).toEqual([
    { customer: "cus_fixture", limit: "100" },
    { customer: "cus_fixture", limit: "100", starting_after: "sub_unbound" },
    { customer: "cus_fixture", limit: "100" },
  ]);
  const before = fetch.mock.calls.length;
  expect(await setStorefrontStripeCancellation(stripe, scope, { ...input, owner: "other" })).toBe(
    false,
  );
  expect(
    await setStorefrontStripeCancellation(stripe, scope, { ...input, customerId: "cus_other" }),
  ).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(before);
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(true);
  expect(updates).toHaveLength(1);
  expect(updates[0]?.body.get("cancel_at_period_end")).toBe("true");
  expect(updates[0]?.key).toContain(input.requestId);
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(true);
  expect(updates).toHaveLength(1);
  expect(
    await setStorefrontStripeCancellation(stripe, scope, {
      ...input,
      requestId: randomUUID(),
      cancel: false,
    }),
  ).toBe(true);
  expect(updates).toHaveLength(2);

  subscription.customer = "cus_other";
  await expect(readStorefrontStripeRenewal(stripe, scope, input)).rejects.toThrow("does not match");
  subscription.customer = "cus_fixture";
  subscription.status = "canceled";
  await expect(billing.listShopperSubscriptions("shopper", "cus_fixture")).resolves.toMatchObject({
    subscriptions: [],
  });
  const archive = await billing.listShopperSubscriptions("shopper", "cus_fixture", true);
  expect(archive.subscriptions).toMatchObject([{ signupId, status: "canceled" }]);
  if (!archive.nextCursor) {
    throw new Error("Expected a cursor for the next canceled Stripe page.");
  }
  await expect(
    billing.listShopperSubscriptions("shopper", "cus_fixture", true, archive.nextCursor),
  ).resolves.toMatchObject({ hasMore: false, subscriptions: [{ signupId, status: "canceled" }] });
  await expect(
    billing.listShopperSubscriptions("other", "cus_fixture", true),
  ).resolves.toMatchObject({
    subscriptions: [],
  });
  const lastQuery = new URL(String(fetch.mock.calls.at(-1)?.[0]));
  expect(lastQuery.searchParams.get("status")).toBe("canceled");
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(false);
  expect(updates).toHaveLength(2);
  subscription.status = "active";
  await expect(billing.listShopperInvoices({ ...input, owner: "other" })).resolves.toBeNull();
  expect(invoices).not.toHaveBeenCalled();
  await expect(billing.listShopperInvoices(input)).resolves.toEqual({
    hasMore: true,
    invoices: [
      {
        number: invoice.number,
        createdAt: invoice.created,
        status: "paid",
        amount: 1200,
        currency: "USD",
        url: invoice.hosted_invoice_url,
      },
    ],
  });
  const invoiceRequest = fetch.mock.calls
    .map(([request]) => new URL(String(request)))
    .find((request) => request.pathname === "/v1/invoices");
  expect(invoiceRequest?.searchParams.get("subscription")).toBe(subscription.id);
  await expect(billing.renewal({ ...input, owner: "other" })).resolves.toBeNull();
  expect(preview).not.toHaveBeenCalled();
  await expect(billing.renewal(input)).resolves.toEqual({
    cancelAtPeriodEnd: false,
    estimate: { amount: 1234, currency: "USD" },
  });
  preview.mockReturnValueOnce(
    Response.json({ error: { message: "No upcoming invoice" } }, { status: 400 }),
  );
  await expect(billing.renewal(input)).resolves.toEqual({ cancelAtPeriodEnd: false });
  subscription.cancel_at_period_end = true;
  await expect(billing.renewal(input)).resolves.toEqual({ cancelAtPeriodEnd: true });
  expect(preview).toHaveBeenCalledTimes(2);
  subscription.cancel_at_period_end = false;
  const plans = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    planChanges: [{ priceId: nextPrice.id, label: "Plus" }],
    planChangeProration: proration,
  });
  await expect(plans.planOptions(input)).resolves.toMatchObject([
    {
      priceId: nextPrice.id,
      label: "Plus",
      amount: 1800,
      currency: "USD",
      proration: proration ?? "none",
    },
  ]);
  const swap = { ...input, requestId: randomUUID(), priceId: nextPrice.id };
  await expect(plans.changePlan({ ...swap, owner: "other" })).resolves.toBe(false);
  await expect(plans.changePlan({ ...swap, priceId: "price_unknown" })).resolves.toBe(false);
  expect(updates).toHaveLength(2);
  let decline: unknown;
  if (proration === "always_invoice") {
    rejectImmediatePayment = true;
    decline = await plans
      .changePlan({ ...swap, requestId: randomUUID() })
      .catch((error: unknown) => error);
    rejectImmediatePayment = false;
  }
  expect(decline).toEqual(
    proration === "always_invoice"
      ? expect.objectContaining({
          message: "Card declined",
        })
      : undefined,
  );
  await expect(readStorefrontStripeRenewal(stripe, scope, input)).resolves.toMatchObject({
    items: { data: [{ price: { id: currentPrice.id } }] },
  });
  await expect(plans.changePlan(swap)).resolves.toBe(true);
  await expect(plans.changePlan(swap)).resolves.toBe(true);
  expect(updates).toHaveLength(proration === "always_invoice" ? 4 : 3);
  expect(updates.at(-1)?.body.get("proration_behavior")).toBe(proration ?? "none");
  expect(updates.at(-1)?.body.get("items[0][quantity]")).toBe("2");
  expect(updates.at(-1)?.body.get("payment_behavior")).toBe(
    proration === "always_invoice" ? "error_if_incomplete" : null,
  );
  await expect(readStorefrontStripeRenewal(stripe, scope, input)).resolves.toMatchObject({
    items: { data: [{ price: { id: nextPrice.id } }] },
  });
  await expect(plans.status("shopper", signupId)).resolves.toBe("active");
  await expect(plans.changePlan({ ...swap, quantity: 3 })).resolves.toBe(false);

  const quantityPlans = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    planChanges: [{ priceId: nextPrice.id, label: "Plus" }],
    planChangeQuantityLimit: 4,
  });
  await expect(quantityPlans.planOptions(input)).resolves.toMatchObject([
    { priceId: nextPrice.id, quantity: 2, quantityLimit: 4 },
  ]);
  await expect(quantityPlans.changePlan({ ...swap, quantity: 5 })).resolves.toBe(false);
  await expect(quantityPlans.changePlan({ ...swap, quantity: 1.5 })).resolves.toBe(false);
  const resize = { ...swap, requestId: randomUUID(), quantity: 3 };
  await expect(quantityPlans.changePlan(resize)).resolves.toBe(true);
  const quantityUpdate = updates.at(-1);
  await expect(quantityPlans.changePlan(resize)).resolves.toBe(true);
  expect(updates.at(-1)).toBe(quantityUpdate);
  expect(quantityUpdate?.body.get("items[0][quantity]")).toBe("3");
  await expect(readStorefrontStripeRenewal(stripe, scope, input)).resolves.toMatchObject({
    items: { data: [{ quantity: 3, price: { id: nextPrice.id } }] },
  });
  const annualPlan = { priceId: annualPrice.id, label: "Annual" };
  const annualChange = { ...input, requestId: randomUUID(), priceId: annualPrice.id };
  const annualOptions = {
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    planChanges: [annualPlan],
  };
  const fixedInterval = createStorefrontStripeBilling(annualOptions);
  await expect(fixedInterval.planOptions(input)).resolves.toEqual([]);
  await expect(fixedInterval.changePlan(annualChange)).resolves.toBe(false);

  const flexibleInterval = createStorefrontStripeBilling({
    ...annualOptions,
    allowPlanIntervalChanges: true,
  });
  await expect(flexibleInterval.planOptions(input)).resolves.toMatchObject([
    { priceId: annualPrice.id, quantity: 3, interval: "year", resetsBillingDate: true },
  ]);
  await expect(flexibleInterval.changePlan(annualChange)).resolves.toBe(true);
  const annualUpdate = updates.at(-1);
  await expect(flexibleInterval.changePlan(annualChange)).resolves.toBe(true);
  expect(updates.at(-1)).toBe(annualUpdate);
  expect(annualUpdate?.body.get("billing_cycle_anchor[type]")).toBe("now");
  expect(annualUpdate?.body.get("payment_behavior")).toBe("error_if_incomplete");
  expect(annualUpdate?.body.get("items[0][quantity]")).toBe("3");
  const recovery = createStorefrontStripeBilling({
    ...annualOptions,
    allowPlanIntervalChanges: true,
    allowPlanPaymentRecovery: true,
    planChanges: [{ priceId: currentPrice.id, label: "Monthly" }],
  });
  const recoveryChange = { ...input, requestId: randomUUID(), priceId: currentPrice.id };
  const payment = { invoiceUrl: "https://invoice.stripe.com/i/test" };
  await expect(recovery.requestPlanChange(recoveryChange)).resolves.toEqual(payment);
  const pendingUpdateRequest = updates.at(-1);
  await expect(recovery.requestPlanChange(recoveryChange)).resolves.toEqual(payment);
  expect(updates.at(-1)).toBe(pendingUpdateRequest);
  expect(pendingUpdateRequest?.body.get("payment_behavior")).toBe("pending_if_incomplete");
  expect(subscription.items.data[0]?.price.id).toBe(annualPrice.id);
  await expect(recovery.pendingPlanPayment(input)).resolves.toBe(payment.invoiceUrl);
  await expect(recovery.changePlan(recoveryChange)).resolves.toBe(false);
  await expect(recovery.pendingPlanPayment({ ...input, owner: "other" })).resolves.toBeNull();
  pendingInvoiceCustomer = "cus_other";
  await expect(recovery.pendingPlanPayment(input)).resolves.toBeNull();
  pendingInvoiceCustomer = subscription.customer;
  subscription.items.data[0] = pendingItem;
  subscription.pending_update = null;
  await expect(recovery.pendingPlanPayment(input)).resolves.toBeNull();
  await expect(recovery.requestPlanChange(recoveryChange)).resolves.toBe(true);

  subscription.items.data[0] = { id: "si_fixture", quantity: 1, price: currentPrice };
  await expect(billing.cancelImmediately(input)).resolves.toBe(false);
  const immediate = createStorefrontStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    allowImmediateCancellation: true,
  });
  await expect(immediate.cancelImmediately({ ...input, owner: "other" })).resolves.toBe(false);
  expect(deletes).toHaveLength(0);
  await expect(immediate.cancelImmediately(input)).resolves.toBe(true);
  await expect(immediate.cancelImmediately(input)).resolves.toBe(true);
  expect(deletes).toHaveLength(1);
  expect(deletes[0]?.get("invoice_now")).toBe("false");
  expect(deletes[0]?.get("prorate")).toBe("false");
  await expect(immediate.status(input.owner, signupId)).resolves.toBe("canceled");
});

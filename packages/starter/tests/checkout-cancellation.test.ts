import { getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { cancellationResult } from "../src/checkout-client.ts";
import { checkoutRoutes } from "../src/checkout-routes.ts";
import {
  cmsOperation,
  confirmCart,
  context,
  createCart,
  setStripeCustomerResolver,
} from "./checkout-host-fixture.ts";

it("keeps a returning guest's checkout held and distinguishes explicit cancellation outcomes", async () => {
  expect(checkoutRoutes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "/checkout" }),
      expect.objectContaining({ path: "/checkout/result" }),
    ]),
  );
  const cookie = await createCart();
  const other = await createCart();
  const checkoutId = await confirmCart(cookie);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_starter");
  let status = "open";
  let paymentStatus = "unpaid";
  const checkoutSessionRequests: Array<{
    idempotencyKey: string | null;
    successUrl: string | null;
    cancelUrl: string | null;
  }> = [];
  const stripe = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/account") {
      return Response.json({ id: "acct_starter" });
    }
    if (pathname === "/v1/checkout/sessions") {
      const form = new URLSearchParams(await request.text());
      checkoutSessionRequests.push({
        idempotencyKey: request.headers.get("idempotency-key"),
        successUrl: form.get("success_url"),
        cancelUrl: form.get("cancel_url"),
      });
      return Response.json({
        id: "cs_test_starter",
        mode: "payment",
        livemode: false,
        status,
        payment_status: paymentStatus,
        metadata: { checkoutAttemptId: checkoutId },
        amount_total: 2300,
        currency: "usd",
        expires_at: Number(form.get("expires_at")),
        url: "https://checkout.stripe.com/c/pay/cs_test_starter",
      });
    }
    if (pathname.endsWith("/expire")) {
      status = "expired";
    }
    if (pathname.startsWith("/v1/checkout/sessions/cs_test_starter")) {
      return Response.json({
        id: "cs_test_starter",
        mode: "payment",
        livemode: false,
        status,
        payment_status: paymentStatus,
        metadata: { checkoutAttemptId: checkoutId },
        amount_total: 2300,
        currency: "usd",
        payment_intent: null,
      });
    }
    throw new Error("Unexpected Stripe request");
  });
  vi.stubGlobal("fetch", stripe);
  const input = { checkoutId };
  const start = () => cmsOperation("tancommerceStartCheckout", input, cookie, "POST");
  const cancel = (owner = cookie) =>
    cmsOperation("tancommerceCancelCheckout", input, owner, "POST");
  const read = () => cmsOperation("tancommerceGetCheckoutStatus", input, cookie);
  expect((await cancel(other)).status).toBe(404);
  expect((await start()).status).toBe(200);
  expect(checkoutSessionRequests).toHaveLength(1);
  expect(checkoutSessionRequests[0]?.idempotencyKey).toBeTruthy();
  expect(checkoutSessionRequests[0]?.successUrl).toContain(checkoutId);
  expect(checkoutSessionRequests[0]?.cancelUrl).toContain(checkoutId);
  for (const _return of ["first return", "reopened"]) {
    expect(await (await read()).json()).toMatchObject({ result: { paymentStatus: "pending" } });
  }
  expect(stripe.mock.calls).toHaveLength(2);
  const outcome = async () =>
    cancellationResult.parse((await (await cancel()).json()).result).outcome;
  status = "complete";
  expect(await outcome()).toBe("pending");
  paymentStatus = "paid";
  expect(await outcome()).toBe("payment_detected");
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkoutId }))?.doc
      .reservationState,
  ).toBe("held");
  status = "open";
  paymentStatus = "unpaid";
  expect(await outcome()).toBe("cancelled");
  expect(await outcome()).toBe("cancelled");
  expect(await (await read()).json()).toMatchObject({ result: { paymentStatus: "expired" } });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    1,
  );
});

it("lets the host resolve an existing Stripe Customer for single-store checkout", async () => {
  const cookie = await createCart();
  const checkoutId = await confirmCart(cookie);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_starter");
  const resolveStripeCustomerId = vi.fn(({ owner }: { owner: string }) => {
    expect(owner).toMatch(/^guest:/);
    return "cus_starter";
  });
  setStripeCustomerResolver(resolveStripeCustomerId);
  const savedCustomerRequests: Array<{
    customer: string | null;
    customerEmail: string | null;
    redisplayFilter: string | null;
  }> = [];
  const stripe = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/account") {
      return Response.json({ id: "acct_starter" });
    }
    if (pathname === "/v1/checkout/sessions") {
      const form = new URLSearchParams(await request.text());
      savedCustomerRequests.push({
        customer: form.get("customer"),
        customerEmail: form.get("customer_email"),
        redisplayFilter: form.get("saved_payment_method_options[allow_redisplay_filters][0]"),
      });
      return Response.json({
        id: "cs_test_savedmethod",
        mode: "payment",
        livemode: false,
        status: "open",
        payment_status: "unpaid",
        metadata: { checkoutAttemptId: checkoutId },
        amount_total: 2300,
        currency: "usd",
        expires_at: Number(form.get("expires_at")),
        customer: "cus_starter",
        url: "https://checkout.stripe.com/c/pay/cs_test_savedmethod",
      });
    }
    throw new Error("Unexpected Stripe request");
  });
  vi.stubGlobal("fetch", stripe);

  const response = await cmsOperation(
    "tancommerceStartCheckout",
    { checkoutId, customerEmail: "shopper@example.test" },
    cookie,
    "POST",
  );
  expect(response.status).toBe(200);
  expect(savedCustomerRequests).toEqual([
    { customer: "cus_starter", customerEmail: null, redisplayFilter: "always" },
  ]);
  expect(resolveStripeCustomerId).toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.any(Request),
      owner: expect.stringMatching(/^guest:/),
    }),
  );
  expect(stripe).toHaveBeenCalledTimes(2);
});

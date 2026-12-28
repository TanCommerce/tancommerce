import type { CmsOpContext } from "@tanstack/cms-core";
import { stripeOrderRefundOps } from "../src/order-stripe-refund-ops.ts";
import { stripeTaxOrderReference } from "../src/payment-provider/stripe-tax-transaction.ts";
import { resolveOrderRefundComponents } from "../src/order-refund-components.ts";
import { randomUUID } from "node:crypto";
import { getAs, publicContext, runEventDispatch } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  checkoutEvent,
  confirm,
  context,
  getQuoteVersion,
  guest,
  op,
  origin,
  setItem,
  setStripeCheckoutTax,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

it("reconciles a paid checkout and its verified refund through Stripe Tax", async () => {
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  setStripeCheckoutTax({
    account: stripe.settings.account,
    environment: "test",
    addressSource: "shipping",
  });
  await setItem(guest, "sand", 2);
  const noDestination = await confirm(guest, await getQuoteVersion(guest), randomUUID());
  expect(noDestination.status).toBe(409);
  expect(await noDestination.json()).toMatchObject({
    error: { details: { reason: "STRIPE_TAX_DESTINATION_REQUIRED" } },
  });
  const destination = await op("tancommerceSetCheckoutDestination", {
    token: guest,
    method: "POST",
    input: { destination: { country: "US", region: "CA", postcode: "94103" } },
  });
  expect(destination.status).toBe(200);

  let tax = 120;
  let calculates = 0;
  const recorded = new Array<string | null>();
  const originalFetch = stripe.fetchStripe.getMockImplementation();
  stripe.fetchStripe.mockImplementation(async (target, init) => {
    const request = new Request(target, init);
    const path = new URL(request.url).pathname;
    if (path.startsWith("/v1/tax/calculations")) {
      const calculate = request.method === "POST";
      if (calculate) {
        calculates += 1;
      }
      return Response.json({
        id: calculate ? "taxcalc_fixture" + calculates : path.split("/").at(-1),
        object: "tax.calculation",
        livemode: false,
        currency: "usd",
        amount_total: 4600 + tax,
        tax_amount_exclusive: tax,
        tax_amount_inclusive: 0,
        expires_at: 2_000_000_000,
        line_items: {
          object: "list",
          has_more: false,
          data: [
            {
              object: "tax.calculation_line_item",
              reference: "sand",
              amount: 4600,
              amount_tax: tax,
              livemode: false,
              tax_behavior: "exclusive",
            },
          ],
        },
        tax_breakdown: [{ amount: tax, inclusive: false, taxability_reason: "standard_rated" }],
      });
    }
    if (path === "/v1/tax/transactions/create_from_calculation") {
      const params = new URLSearchParams(await request.text());
      recorded.push(params.get("calculation"));
      return Response.json({
        id: "tax_fixture",
        object: "tax.transaction",
        type: "transaction",
        currency: "usd",
        livemode: false,
        reference: params.get("reference"),
      });
    }
    if (!originalFetch) {
      throw new Error("Missing Stripe fixture.");
    }
    return originalFetch(target, init);
  });

  const displayed = await op("tancommerceGetCheckoutQuote", { token: guest });
  const quote = z
    .object({
      result: z.object({
        version: z.string(),
        payableAmount: z.number(),
        adjustments: z.object({ tax: z.number() }),
      }),
    })
    .parse(await displayed.json()).result;
  expect(quote).toMatchObject({ payableAmount: 4720, adjustments: { tax: 120 } });
  tax = 140;
  const stale = await confirm(guest, quote.version, randomUUID());
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { details: { reason: "QUOTE_CHANGED" } } });

  const confirmed = await confirm(guest, await getQuoteVersion(guest), randomUUID());
  expect(confirmed.status).toBe(200);
  const body: unknown = await confirmed.json();
  expect(JSON.stringify(body)).not.toContain("taxcalc_fixture");
  const { id } = z.object({ result: z.object({ id: z.string() }) }).parse(body).result;
  expect(
    (await getAs(context, { collection: "checkout_attempt", id }))?.doc.stripeTaxCalculation,
  ).toMatchObject({ calculationId: "taxcalc_fixture4", amountTotal: 4740, tax: 140 });
  const correctAccount = stripe.settings.account;
  stripe.settings.account = "acct_wrong";
  expect((await start(guest, id)).status).toBe(409);
  expect(stripe.created.size).toBe(0);
  stripe.settings.account = correctAccount;
  expect((await start(guest, id)).status).toBe(200);
  const [session] = stripe.created.values();
  expect(session.amount_total).toBe(4740);
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_checkouttax", session))).status).toBe(204);
  await runEventDispatch();
  await vi.waitFor(async () => {
    expect(
      (await getAs(context, { collection: "checkout_attempt", id }))?.doc.stripeTaxTransaction,
    ).toMatchObject({ status: "recorded", transactionId: "tax_fixture" });
  });
  const order = await getAs(context, { collection: "order", id });
  expect(order?.doc.pricingSnapshot).toMatchObject({
    adjustments: {
      taxBreakdown: { lines: [{ variantId: "sand", amount: 4600, taxAmount: 140 }] },
    },
  });
  expect(
    resolveOrderRefundComponents({
      selection: { items: [{ variantId: "sand", quantity: 1 }], shipping: false, fees: [] },
      quote: order?.doc.pricingSnapshot
        ? {
            ...z.record(z.string(), z.unknown()).parse(order.doc.pricingSnapshot),
            items: order.doc.items,
          }
        : null,
      orderItems: order?.doc.items,
      orderAmount: 4740,
      currency: "USD",
      amount: 2370,
      entries: [],
    }),
  ).toMatchObject({
    items: [{ variantId: "sand", quantity: 1, amount: 2370, taxAmount: 70 }],
  });

  expect(recorded).toEqual(["taxcalc_fixture4"]);

  const taxFetch = stripe.fetchStripe.getMockImplementation();
  if (!taxFetch) {
    throw new Error("Missing tax fixture.");
  }
  let refund: {
    id: string;
    object: string;
    charge: string;
    payment_intent: string;
    created: number;
    amount: number;
    currency: string;
    status: string;
    metadata: { tancommerceRefundRequest: string | null };
  } | null = null;
  const reversalRequests: Array<URLSearchParams> = [];
  stripe.fetchStripe.mockImplementation(async (target, init) => {
    const request = new Request(target, init);
    const path = new URL(request.url).pathname;
    const paymentIntent = "pi_" + session.id;
    if (path === "/v1/charges/ch_fixture") {
      return Response.json({
        id: "ch_fixture",
        object: "charge",
        livemode: false,
        paid: true,
        captured: true,
        amount_captured: 4740,
        amount_refunded: 0,
        currency: "usd",
        payment_intent: paymentIntent,
        transfer_data: null,
      });
    }
    if (path === "/v1/refunds") {
      if (request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        refund = {
          id: "re_fixture",
          object: "refund",
          charge: "ch_fixture",
          payment_intent: paymentIntent,
          created: 1_797_360_000,
          amount: Number(form.get("amount")),
          currency: "usd",
          status: "succeeded",
          metadata: { tancommerceRefundRequest: form.get("metadata[tancommerceRefundRequest]") },
        };
        return Response.json(refund);
      }
      return Response.json({ object: "list", data: refund ? [refund] : [], has_more: false });
    }
    if (path === "/v1/refunds/re_fixture") {
      return Response.json(refund);
    }
    if (path === "/v1/tax/transactions/tax_fixture") {
      return Response.json({
        id: "tax_fixture",
        object: "tax.transaction",
        type: "transaction",
        currency: "usd",
        livemode: false,
        reference: stripeTaxOrderReference(stripe.settings.account, "test", id),
      });
    }
    if (path === "/v1/tax/transactions/tax_fixture/line_items") {
      return Response.json({
        object: "list",
        has_more: false,
        data: [
          {
            id: "tax_li_sand",
            object: "tax.transaction_line_item",
            type: "transaction",
            livemode: false,
            reference: "sand",
            amount: 4600,
            amount_tax: 140,
            tax_behavior: "exclusive",
          },
        ],
      });
    }
    if (path === "/v1/tax/transactions/create_reversal") {
      const form = new URLSearchParams(await request.text());
      const reference = form.get("reference");
      reversalRequests.push(form);
      return Response.json({
        id: "tax_reversedfixture",
        object: "tax.transaction",
        type: "reversal",
        currency: "usd",
        livemode: false,
        reference,
        reversal: { original_transaction: "tax_fixture" },
      });
    }
    const response = await taxFetch(target, init);
    if (path.startsWith("/v1/checkout/sessions/") && request.method === "GET") {
      const body = z.record(z.string(), z.unknown()).parse(await response.json());
      return Response.json({ ...body, status: "complete", client_reference_id: id });
    }
    if (path.startsWith("/v1/payment_intents/") && request.method === "GET") {
      const body = z.record(z.string(), z.unknown()).parse(await response.json());
      return Response.json({
        ...body,
        object: "payment_intent",
        amount: 4740,
        latest_charge: "ch_fixture",
      });
    }
    return response;
  });
  const staff: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1" },
      permissions: ["content.read", "content.publish"],
    },
  };
  const operation = stripeOrderRefundOps({ authorize: async () => true })[0];
  const input = {
    orderId: id,
    requestId: randomUUID(),
    amount: 2370,
    components: { items: [{ variantId: "sand", quantity: 1 }], shipping: false, fees: [] },
  };
  await expect(operation.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: false,
  });
  await expect(operation.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
  });
  await runEventDispatch();
  await vi.waitFor(async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id });
    expect(attempt?.doc.stripeTaxReversals).toMatchObject({
      [input.requestId]: { status: "reversed", transactionId: "tax_reversedfixture" },
    });
  });
  expect(reversalRequests.map((form) => Object.fromEntries(form))).toMatchObject([
    {
      mode: "partial",
      original_transaction: "tax_fixture",
      "line_items[0][original_line_item]": "tax_li_sand",
      "line_items[0][amount]": "-2300",
      "line_items[0][amount_tax]": "-70",
    },
  ]);
}, 20_000);

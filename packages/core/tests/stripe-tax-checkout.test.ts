import { randomUUID } from "node:crypto";
import { getAs, runEventDispatch } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  checkoutEvent,
  confirm,
  context,
  getQuoteVersion,
  guest,
  op,
  setItem,
  setStripeCheckoutTax,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

it("binds a fresh private calculation to the reviewed amount, then records verified payment", async () => {
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  setStripeCheckoutTax({
    account: stripe.settings.account,
    environment: "test",
    addressSource: "shipping",
  });
  await setItem(guest, "sand", 1);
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
        amount_total: 2300 + tax,
        tax_amount_exclusive: tax,
        tax_amount_inclusive: 0,
        expires_at: 2_000_000_000,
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
  expect(quote).toMatchObject({ payableAmount: 2420, adjustments: { tax: 120 } });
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
  ).toMatchObject({ calculationId: "taxcalc_fixture4", amountTotal: 2440, tax: 140 });
  const correctAccount = stripe.settings.account;
  stripe.settings.account = "acct_wrong";
  expect((await start(guest, id)).status).toBe(409);
  expect(stripe.created.size).toBe(0);
  stripe.settings.account = correctAccount;
  expect((await start(guest, id)).status).toBe(200);
  const [session] = stripe.created.values();
  expect(session.amount_total).toBe(2440);
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_checkouttax", session))).status).toBe(204);
  await runEventDispatch();
  await vi.waitFor(async () => {
    expect(
      (await getAs(context, { collection: "checkout_attempt", id }))?.doc.stripeTaxTransaction,
    ).toMatchObject({ status: "recorded", transactionId: "tax_fixture" });
  });
  expect(recorded).toEqual(["taxcalc_fixture4"]);
}, 20_000);

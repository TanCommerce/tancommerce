import { commitDocument, getAs, runEventDispatch } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  checkoutEvent,
  confirmShopper,
  context,
  guest,
  op,
  setAdjustments,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

it.each(["recorded", "reconciliation_required"] as const)(
  "persists %s only after verified payment and ignores repeated deliveries",
  async (status) => {
    setAdjustments({ shipping: 0, discount: 0, tax: 120 });
    await setItem(guest, "sand", 1);
    const { id } = await confirmShopper(guest);
    const attempt = await getAs(context, { collection: "checkout_attempt", id });
    if (!attempt) {
      throw new Error("The verified quote did not create an attempt.");
    }
    const stripe = stripeFixture();
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
    await commitDocument(
      "checkout_attempt",
      id,
      {
        ...attempt.doc,
        stripeTaxCalculation: {
          account: stripe.settings.account,
          environment: "test",
          calculationId: "taxcalc_fixture",
          currency: "USD",
          amountTotal: 2420,
          tax: 120,
        },
      },
      { ctx: context },
    );
    const originalFetch = stripe.fetchStripe.getMockImplementation();
    const record = vi.fn(
      ({
        reference,
      }: {
        reference: string | null;
        calculation: string | null;
        key: string | null;
      }) =>
        Response.json({
          id: "tax_fixture",
          object: "tax.transaction",
          type: "transaction",
          currency: "usd",
          livemode: false,
          reference: status === "recorded" ? reference : "unexpected-provider-reference",
        }),
    );
    stripe.fetchStripe.mockImplementation(async (target, init) => {
      const request = new Request(target, init);
      const path = new URL(request.url).pathname;
      if (path === "/v1/tax/calculations/taxcalc_fixture") {
        return Response.json({
          id: "taxcalc_fixture",
          object: "tax.calculation",
          livemode: false,
          currency: "usd",
          amount_total: 2420,
          tax_amount_exclusive: 120,
          tax_amount_inclusive: 0,
          expires_at: 2_000_000_000,
          tax_breakdown: [{ amount: 120, inclusive: false, taxability_reason: "standard_rated" }],
        });
      }
      if (path === "/v1/tax/transactions/create_from_calculation") {
        const params = new URLSearchParams(await request.text());
        return record({
          calculation: params.get("calculation"),
          reference: params.get("reference"),
          key: request.headers.get("idempotency-key"),
        });
      }
      if (!originalFetch) {
        throw new Error("Stripe fixture missing");
      }
      return originalFetch(target, init);
    });
    expect((await start(guest, id)).status).toBe(200);
    await runEventDispatch();
    expect(record).not.toHaveBeenCalled();

    const [session] = stripe.created.values();
    stripe.capture(session);
    const event = checkoutEvent("evt_stripetaxpaid", session);
    expect((await webhook(event)).status).toBe(204);
    expect((await webhook(event)).status).toBe(204);
    expect((await webhook(checkoutEvent("evt_stripetaxduplicate", session))).status).toBe(204);
    const paid = await getAs(context, { collection: "order", id });
    expect(paid?.doc).toMatchObject({ paymentStatus: "paid", amount: 2420 });
    const settled = await getAs(context, { collection: "checkout_attempt", id });
    expect(settled?.doc).toMatchObject({
      paymentStatus: "paid",
      stripeTaxCalculation: { calculationId: "taxcalc_fixture" },
    });
    await runEventDispatch();
    await vi.waitFor(async () => {
      expect(
        (await getAs(context, { collection: "checkout_attempt", id }))?.doc.stripeTaxTransaction,
      ).toMatchObject({
        status,
        ...(status === "recorded" ? { transactionId: "tax_fixture" } : null),
      });
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0]).toMatchObject({
      calculation: "taxcalc_fixture",
      key: record.mock.calls[0]?.[0].reference,
    });
    const shopper = await op("tancommerceGetCheckoutStatus", {
      token: guest,
      input: { checkoutId: id },
    });
    expect(shopper.status).toBe(200);
    expect(await shopper.text()).not.toMatch(/taxcalc_fixture|tax_fixture/);
  },
  20_000,
);

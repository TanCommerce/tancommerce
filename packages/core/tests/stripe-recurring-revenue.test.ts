import Stripe from "stripe";
import { expect, it, vi } from "vite-plus/test";
import {
  readStripePastDueSubscriptions,
  readStripeRecurringRevenue,
} from "../src/stripe-recurring-revenue.ts";

function subscription(id: string, currency: string, interval: string, unitAmount: number) {
  return {
    id,
    status: "active",
    currency,
    items: {
      has_more: false,
      data: [
        {
          quantity: 1,
          price: {
            currency,
            billing_scheme: "per_unit",
            unit_amount: unitAmount,
            recurring: { interval, interval_count: 1, usage_type: "licensed" },
          },
        },
      ],
    },
  };
}

it("normalizes fixed prices by currency across pages and excludes unrelated and non-active subscriptions", async () => {
  const annual = subscription("sub_year", "usd", "year", 12_000);
  const monthly = subscription("sub_month", "usd", "month", 1500);
  const weekly = subscription("sub_week", "eur", "week", 300);
  const other = subscription("sub_other", "usd", "month", 900);
  const trial = { ...subscription("sub_trial", "usd", "month", 400), status: "trialing" };
  const paused = { ...subscription("sub_paused", "usd", "month", 800), pause_collection: {} };
  const unsupported = {
    ...subscription("sub_multi", "usd", "month", 900),
    items: { has_more: true, data: [] },
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: [annual, other], has_more: true }))
    .mockResolvedValueOnce(
      Response.json({
        data: [monthly, weekly, trial, paused, unsupported],
        has_more: false,
      }),
    );
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });

  await expect(
    readStripeRecurringRevenue(stripe, async ({ id }) => id !== other.id),
  ).resolves.toEqual({
    unsupported: 1,
    byCurrency: [
      { currency: "EUR", amount: 1300, subscriptions: 1 },
      { currency: "USD", amount: 2500, subscriptions: 2 },
    ],
  });
  expect(new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get("starting_after")).toBe(
    other.id,
  );
});

it("rounds once per currency after summing fractional monthly amounts", async () => {
  const data = Array.from({ length: 6 }, (_, index) =>
    subscription(`sub_year${index}`, "usd", "year", 1),
  );
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ data, has_more: false }));
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  await expect(readStripeRecurringRevenue(stripe, async () => true)).resolves.toEqual({
    unsupported: 0,
    byCurrency: [{ currency: "USD", amount: 1, subscriptions: 6 }],
  });
});

it("rejects a total outside the safe minor-unit range", async () => {
  const data = [
    subscription("sub_large", "usd", "month", Number.MAX_SAFE_INTEGER),
    subscription("sub_extra", "usd", "month", 1),
  ];
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ data, has_more: false }));
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  await expect(readStripeRecurringRevenue(stripe, async () => true)).rejects.toThrow(
    "Stripe recurring revenue exceeds the supported range.",
  );
});

it("counts owned past-due subscriptions across pages without returning identifiers", async () => {
  const overdue = { ...subscription("sub_due", "usd", "month", 1200), status: "past_due" };
  const foreign = { ...overdue, id: "sub_foreign" };
  const unsupported = { ...overdue, id: "sub_multiple", items: { has_more: true, data: [] } };
  const second = { ...subscription("sub_second", "eur", "year", 6000), status: "past_due" };
  const active = subscription("sub_recovered", "usd", "month", 1200);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: [overdue, foreign], has_more: true }))
    .mockResolvedValueOnce(Response.json({ data: [second, unsupported, active], has_more: false }));
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  await expect(
    readStripePastDueSubscriptions(stripe, async ({ id }) => id !== foreign.id),
  ).resolves.toEqual({
    count: 3,
    prices: [
      { currency: "USD", amount: 1200, interval: "month", intervalCount: 1 },
      { currency: "EUR", amount: 6000, interval: "year", intervalCount: 1 },
    ],
  });
  expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get("status")).toBe("past_due");
  expect(new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get("starting_after")).toBe(
    foreign.id,
  );
});

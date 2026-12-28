import { afterEach, expect, it, vi } from "vite-plus/test";
import { calculateStripeTax } from "../src/payment-provider/index.ts";
import type { StripeTaxCalculationInput } from "../src/payment-provider/index.ts";

const input: StripeTaxCalculationInput = {
  secretKey: "sk_test_fixture",
  account: "acct_fixture",
  environment: "test",
  currency: "USD",
  addressSource: "shipping",
  address: { country: "US", region: "CA", postcode: "94103" },
  lines: [{ amount: 1200, reference: "discounted-line", taxCode: "txcd_10000000" }],
  shipping: { amount: 300, taxCode: "txcd_92010001" },
};

const fixture = {
  id: "taxcalc_fixture",
  object: "tax.calculation",
  livemode: false,
  currency: "usd",
  amount_total: 1620,
  tax_amount_exclusive: 120,
  tax_amount_inclusive: 0,
  expires_at: 2_000_000_000,
  tax_breakdown: [{ amount: 120, inclusive: false, taxability_reason: "standard_rated" }],
};

function stripeFixture(result: object, platform = input.account, list?: object) {
  const posted = new Array<URLSearchParams>();
  const fetch = vi.fn(async (target: string | URL | Request, init?: RequestInit) => {
    const request = new Request(target, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/account") {
      return Response.json({ object: "account", id: platform });
    }
    if (pathname === "/v1/tax/calculations/taxcalc_fixture/line_items" && list) {
      return Response.json(list);
    }
    expect(pathname).toBe("/v1/tax/calculations");
    expect(request.method).toBe("POST");
    posted.push(new URLSearchParams(await request.text()));
    return Response.json(result);
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, posted };
}

afterEach(() => vi.unstubAllGlobals());

it("verifies the platform and returns an exclusive-tax calculation for the discounted quote base", async () => {
  const { posted } = stripeFixture(fixture);
  expect(await calculateStripeTax(input)).toEqual({
    status: "calculated",
    calculationId: "taxcalc_fixture",
    account: "acct_fixture",
    environment: "test",
    currency: "USD",
    amountBeforeTax: 1500,
    tax: 120,
    amountTotal: 1620,
    expiresAt: fixture.expires_at,
    taxabilityReasons: ["standard_rated"],
  });
  expect(posted).toHaveLength(1);
  expect(Object.fromEntries(posted[0])).toMatchObject({
    currency: "usd",
    "customer_details[address_source]": "shipping",
    "customer_details[address][postal_code]": "94103",
    "line_items[0][amount]": "1200",
    "line_items[0][reference]": "discounted-line",
    "line_items[0][tax_behavior]": "exclusive",
    "line_items[0][tax_code]": "txcd_10000000",
    "shipping_cost[amount]": "300",
    "shipping_cost[tax_behavior]": "exclusive",
  });
});

it.each([
  { livemode: true },
  { currency: "eur" },
  { expires_at: 1 },
  { amount_total: 1600 },
  { tax_amount_inclusive: 100 },
  { tax_breakdown: [] },
])("rejects inconsistent provider results %#", async (override) => {
  stripeFixture({ ...fixture, ...override });
  await expect(calculateStripeTax(input)).resolves.toEqual({ status: "unavailable" });
});

it("does not calculate under an unexpected account or invalid pricing input", async () => {
  const { fetch, posted } = stripeFixture(fixture, "acct_other");
  await expect(calculateStripeTax(input)).resolves.toEqual({ status: "unavailable" });
  await expect(calculateStripeTax({ ...input, environment: "live" })).resolves.toEqual({
    status: "unavailable",
  });
  await expect(
    calculateStripeTax({ ...input, lines: [input.lines[0], input.lines[0]] }),
  ).resolves.toEqual({ status: "unavailable" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(posted).toEqual([]);
});

const lineBreakdown = {
  object: "list",
  has_more: false,
  data: [
    {
      object: "tax.calculation_line_item",
      livemode: false,
      reference: "discounted-line",
      amount: 1200,
      amount_tax: 90,
      tax_behavior: "exclusive",
    },
  ],
};
const shippingBreakdown = { amount: 300, amount_tax: 30, tax_behavior: "exclusive" };

it("reconciles expanded item and shipping allocations to the verified tax total", async () => {
  const { posted } = stripeFixture({
    ...fixture,
    line_items: lineBreakdown,
    shipping_cost: shippingBreakdown,
  });
  await expect(calculateStripeTax({ ...input, includeBreakdown: true })).resolves.toMatchObject({
    status: "calculated",
    tax: 120,
    breakdown: {
      lines: [{ reference: "discounted-line", amount: 1200, tax: 90 }],
      shipping: { amount: 300, tax: 30 },
    },
  });
  expect(posted[0].get("expand[0]")).toBe("line_items");
});

it("reads the complete line list when the expanded result is truncated", async () => {
  const { fetch } = stripeFixture(
    {
      ...fixture,
      line_items: { ...lineBreakdown, has_more: true },
      shipping_cost: shippingBreakdown,
    },
    input.account,
    lineBreakdown,
  );
  await expect(calculateStripeTax({ ...input, includeBreakdown: true })).resolves.toMatchObject({
    status: "calculated",
    breakdown: { shipping: { amount: 300, tax: 30 } },
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("rejects component taxes that do not add up to the provider total", async () => {
  stripeFixture({
    ...fixture,
    line_items: lineBreakdown,
    shipping_cost: { ...shippingBreakdown, amount_tax: 29 },
  });
  await expect(calculateStripeTax({ ...input, includeBreakdown: true })).resolves.toEqual({
    status: "unavailable",
  });
});

import { afterEach, expect, it, vi } from "vite-plus/test";
import { recordStripeTaxTransaction } from "../src/payment-provider/index.ts";
import type { StripeTaxTransactionInput } from "../src/payment-provider/index.ts";

const input: StripeTaxTransactionInput = {
  secretKey: "sk_test_fixture",
  account: "acct_fixture",
  environment: "test",
  currency: "USD",
  calculationId: "taxcalc_fixture",
  paidAmount: 1620,
  tax: 120,
  orderReference: "order-fixture",
};
const calculation = {
  id: input.calculationId,
  object: "tax.calculation",
  livemode: false,
  currency: "usd",
  amount_total: input.paidAmount,
  tax_amount_exclusive: input.tax,
  tax_amount_inclusive: 0,
  expires_at: 2_000_000_000,
  tax_breakdown: [{ amount: 120, inclusive: false, taxability_reason: "standard_rated" }],
};

function fixture(
  options: {
    result?: object;
    platform?: string;
    loseResponse?: boolean;
    wrongReference?: boolean;
  } = {},
) {
  const writes = new Array<{
    reference: string | null;
    calculation: string | null;
    key: string | null;
  }>();
  vi.stubGlobal("fetch", async (target: Request | URL | string, init?: RequestInit) => {
    const request = new Request(target, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/account") {
      return Response.json({ object: "account", id: options.platform ?? input.account });
    }
    if (pathname === "/v1/tax/calculations/" + input.calculationId) {
      return Response.json({ ...calculation, ...options.result });
    }
    expect(pathname).toBe("/v1/tax/transactions/create_from_calculation");
    expect(request.method).toBe("POST");
    const body = new URLSearchParams(await request.text());
    const reference = body.get("reference");
    writes.push({
      reference,
      calculation: body.get("calculation"),
      key: request.headers.get("idempotency-key"),
    });
    if (options.loseResponse) {
      throw new Error("fixture lost response");
    }
    return Response.json({
      object: "tax.transaction",
      id: "tax_fixture",
      type: "transaction",
      livemode: false,
      currency: "usd",
      reference: options.wrongReference ? "other-sale" : reference,
    });
  });
  return writes;
}

afterEach(() => vi.unstubAllGlobals());

it("records a verified calculation using one stable reference and idempotency key across retries", async () => {
  const writes = fixture();
  const first = await recordStripeTaxTransaction(input);
  expect(first).toMatchObject({ status: "recorded", transactionId: "tax_fixture" });
  expect(await recordStripeTaxTransaction(input)).toEqual(first);
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]?.reference).toMatch(/^tancommerce-tax-[a-f0-9]{64}$/);
  expect(writes[0]?.key).toBe(writes[0]?.reference);
  expect(writes[0]?.calculation).toBe(input.calculationId);
});

it.each([
  { amount_total: 1700 },
  { tax_amount_exclusive: 10 },
  { currency: "eur" },
  { expires_at: 1 },
  { livemode: true },
])("never records a mismatched or expired calculation %#", async (result) => {
  const writes = fixture({ result });
  await expect(recordStripeTaxTransaction(input)).resolves.toEqual({ status: "unavailable" });
  expect(writes).toEqual([]);
});

it("never submits under a different Stripe account", async () => {
  const writes = fixture({ platform: "acct_other" });
  await expect(recordStripeTaxTransaction(input)).resolves.toEqual({ status: "unavailable" });
  expect(writes).toEqual([]);
});

it.each([{ loseResponse: true }, { wrongReference: true }])(
  "returns the reconciliation reference after an uncertain write %#",
  async (options) => {
    const writes = fixture(options);
    expect(await recordStripeTaxTransaction(input)).toEqual({
      status: "reconciliation_required",
      reference: writes[0]?.reference,
    });
    expect(writes).toHaveLength(1);
  },
);

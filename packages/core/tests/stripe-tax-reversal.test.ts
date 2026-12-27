import { afterEach, expect, it, vi } from "vite-plus/test";
import { reverseStripeTaxTransaction } from "../src/payment-provider/index.ts";
import type { StripeTaxReversalInput } from "../src/payment-provider/index.ts";
import { stripeTaxOrderReference } from "../src/payment-provider/stripe-tax-transaction.ts";

const input: StripeTaxReversalInput = {
  account: "acct_fixture",
  secretKey: "sk_test_fixture",
  environment: "test",
  currency: "USD",
  orderReference: "order-fixture",
  transactionId: "tax_fixture",
  paymentIntentId: "pi_fixture",
  refundId: "re_fixture",
  paidAmount: 1500,
  refundAmount: 500,
};

function fixture(
  options: {
    refund?: object;
    payment?: object;
    transaction?: object;
    refundAmount?: number;
    lost?: boolean;
    lines?: Array<object>;
    hasMore?: boolean;
  } = {},
) {
  const writes = new Array<{ fields: Record<string, string>; key: string | null }>();
  vi.stubGlobal("fetch", async (target: Request | URL | string, init?: RequestInit) => {
    const request = new Request(target, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/account") {
      return Response.json({ object: "account", id: input.account });
    }
    if (pathname === "/v1/payment_intents/" + input.paymentIntentId) {
      return Response.json({
        id: input.paymentIntentId,
        object: "payment_intent",
        livemode: false,
        status: "succeeded",
        amount_received: input.paidAmount,
        currency: "usd",
        ...options.payment,
      });
    }
    if (pathname === "/v1/refunds/" + input.refundId) {
      return Response.json({
        id: input.refundId,
        object: "refund",
        status: "succeeded",
        currency: "usd",
        amount: options.refundAmount ?? input.refundAmount,
        payment_intent: input.paymentIntentId,
        ...options.refund,
      });
    }
    if (pathname === "/v1/tax/transactions/" + input.transactionId) {
      return Response.json({
        id: input.transactionId,
        object: "tax.transaction",
        type: "transaction",
        livemode: false,
        currency: "usd",
        reference: stripeTaxOrderReference(input.account, input.environment, input.orderReference),
        ...options.transaction,
      });
    }
    if (pathname === "/v1/tax/transactions/" + input.transactionId + "/line_items") {
      return Response.json({
        object: "list",
        has_more: options.hasMore ?? false,
        data: options.lines ?? [],
      });
    }
    const fields = Object.fromEntries(new URLSearchParams(await request.text()));
    writes.push({ fields, key: request.headers.get("idempotency-key") });
    if (options.lost) {
      throw new Error("Fixture response lost");
    }
    return Response.json({
      id: "tax_reversalfixture",
      object: "tax.transaction",
      livemode: false,
      currency: "usd",
      reference: fields.reference,
      type: "reversal",
      reversal: { original_transaction: input.transactionId },
    });
  });
  return writes;
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  { refundAmount: 500, mode: "partial", flatAmount: "-500" },
  { refundAmount: 1500, mode: "full", flatAmount: undefined },
])(
  "records $mode refunds and reuses the same reference on retries",
  async ({ refundAmount, mode, flatAmount }) => {
    const writes = fixture({ refundAmount });
    const result = await reverseStripeTaxTransaction({ ...input, refundAmount });
    expect(result).toMatchObject({ status: "reversed", transactionId: "tax_reversalfixture" });
    expect(await reverseStripeTaxTransaction({ ...input, refundAmount })).toEqual(result);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]?.fields).toMatchObject({ mode, original_transaction: input.transactionId });
    expect(writes[0]?.fields.flat_amount).toBe(flatAmount);
    expect(writes[0]?.key).toBe(writes[0]?.fields.reference);
  },
);

it.each([
  { refund: { status: "pending" } },
  { refund: { payment_intent: "pi_other" } },
  { refund: { amount: 501 } },
  { payment: { amount_received: 1400 } },
  { transaction: { reference: "wrong-order" } },
  { transaction: { livemode: true } },
])("does not reverse mismatched or unverified evidence %#", async (options) => {
  const writes = fixture(options);
  expect(await reverseStripeTaxTransaction(input)).toEqual({ status: "unavailable" });
  expect(writes).toEqual([]);
});

it("returns a reconciliation reference if a reversal may have been written", async () => {
  const writes = fixture({ lost: true });
  expect(await reverseStripeTaxTransaction(input)).toEqual({
    status: "reconciliation_required",
    reference: writes[0]?.key,
  });
  expect(writes).toHaveLength(1);
});

const originalLine = {
  id: "tax_li_original",
  object: "tax.transaction_line_item",
  type: "transaction",
  livemode: false,
  tax_behavior: "exclusive",
  reference: "variant-fixture",
  amount: 800,
  amount_tax: 80,
};
const components = {
  items: [{ variantId: "variant-fixture", amount: 330, taxAmount: 30 }],
  shipping: { amount: 170, taxAmount: 20 },
};

it("reverses the matched Stripe line and shipping net and tax independently", async () => {
  const writes = fixture({
    lines: [originalLine],
    transaction: { shipping_cost: { amount: 300, amount_tax: 40, tax_behavior: "exclusive" } },
  });
  expect(await reverseStripeTaxTransaction({ ...input, components })).toMatchObject({
    status: "reversed",
  });
  expect(writes).toHaveLength(1);
  expect(writes[0].fields).toMatchObject({
    mode: "partial",
    "line_items[0][original_line_item]": "tax_li_original",
    "line_items[0][reference]": "variant-fixture",
    "line_items[0][amount]": "-300",
    "line_items[0][amount_tax]": "-30",
    "shipping_cost[amount]": "-150",
    "shipping_cost[amount_tax]": "-20",
  });
  expect(writes[0].fields).not.toHaveProperty("flat_amount");
});

it.each([
  { lines: [{ ...originalLine, reference: "unknown-variant" }] },
  { lines: [{ ...originalLine, amount_tax: 20 }] },
  { lines: [originalLine], hasMore: true },
])("requires a complete matching component allocation %#", async (options) => {
  const writes = fixture({
    ...options,
    transaction: { shipping_cost: { amount: 300, amount_tax: 40, tax_behavior: "exclusive" } },
  });
  expect(await reverseStripeTaxTransaction({ ...input, components })).toEqual({
    status: "allocation_required",
  });
  expect(writes).toEqual([]);
});

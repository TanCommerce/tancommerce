import { afterEach, expect, it, vi } from "vite-plus/test";
import { inspectStripeTransferReversal } from "../src/payment-provider/stripe-transfer-reversal.ts";

const input = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  transferId: "tr_123",
  recipientId: "acct_seller",
  sourceChargeId: "ch_123",
  movementId: `movement-${"a".repeat(64)}`,
  transferGroup: `order-${"b".repeat(64)}`,
  amount: 700,
  currency: "USD",
  reversalId: "trr_123",
  expectedAmount: 300,
};
const transfer = {
  id: "tr_123",
  object: "transfer",
  destination: "acct_seller",
  source_transaction: "ch_123",
  livemode: false,
  amount: 700,
  amount_reversed: 300,
  reversed: false,
  currency: "usd",
  metadata: { tancommerceMovementId: input.movementId },
  transfer_group: input.transferGroup,
};
const reversal = {
  id: "trr_123",
  object: "transfer_reversal",
  transfer: "tr_123",
  amount: 300,
  currency: "usd",
};

function mockStripe(
  reversalResult: unknown,
  transferResult: unknown = transfer,
  platform = "acct_platform",
) {
  const calls: Array<string> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      calls.push(
        `${init?.method ?? (typeof value !== "string" && "method" in value ? value.method : "GET")} ${url.pathname}`,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: platform, object: "account" });
      }
      if (url.pathname === "/v1/transfers/tr_123") {
        return Response.json(transferResult);
      }
      if (url.pathname === "/v1/transfers/tr_123/reversals/trr_123") {
        return Response.json(reversalResult);
      }
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

it("verifies a specific reversal through read-only requests", async () => {
  const calls = mockStripe(reversal);
  expect(await inspectStripeTransferReversal(input)).toEqual({
    status: "observed",
    reversalId: "trr_123",
    amount: 300,
  });
  expect(calls).toEqual([
    "GET /v1/account",
    "GET /v1/transfers/tr_123",
    "GET /v1/transfers/tr_123/reversals/trr_123",
  ]);
});

it("rejects mismatched reversal, transfer, account and amount evidence", async () => {
  for (const result of [
    { ...reversal, id: "trr_other" },
    { ...reversal, transfer: "tr_other" },
    { ...reversal, amount: 301 },
    { ...reversal, currency: "eur" },
    { ...reversal, object: "other" },
  ]) {
    mockStripe(result);
    expect(await inspectStripeTransferReversal(input)).toEqual({ status: "unavailable" });
  }
  for (const result of [
    { ...transfer, destination: "acct_other" },
    { ...transfer, amount_reversed: 299 },
  ]) {
    const calls = mockStripe(reversal, result);
    expect(await inspectStripeTransferReversal(input)).toEqual({ status: "unavailable" });
    expect(calls).toHaveLength(2);
  }
  const calls = mockStripe(reversal, transfer, "acct_other");
  expect(await inspectStripeTransferReversal(input)).toEqual({ status: "unavailable" });
  expect(calls).toHaveLength(1);
});

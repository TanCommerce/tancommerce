import { afterEach, expect, it, vi } from "vite-plus/test";
import { findStripeTransfer, inspectStripeTransfer } from "../src/payment-provider/index.ts";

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
};
const transfer = {
  id: "tr_123",
  object: "transfer",
  destination: "acct_seller",
  source_transaction: "ch_123",
  livemode: false,
  amount: 700,
  amount_reversed: 0,
  reversed: false,
  currency: "usd",
  metadata: { tancommerceMovementId: input.movementId },
  transfer_group: input.transferGroup,
};

afterEach(() => vi.unstubAllGlobals());

function mockStripe(payload: unknown, platform = "acct_platform") {
  const calls: Array<string> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      calls.push(
        `${typeof value !== "string" && "method" in value ? value.method : "GET"} ${url.pathname}`,
      );
      return Response.json(
        url.pathname === "/v1/account" ? { id: platform, object: "account" } : payload,
      );
    }),
  );
  return calls;
}

it("retrieves and binds a transfer without asserting seller payout", async () => {
  const calls = mockStripe(transfer);
  expect(await inspectStripeTransfer(input)).toEqual({
    status: "observed",
    transferId: input.transferId,
    amount: 700,
    currency: "USD",
    amountReversed: 0,
  });
  expect(calls).toEqual(["GET /v1/account", "GET /v1/transfers/tr_123"]);
});

it("observes partial and full reversal amounts separately from transfer creation", async () => {
  mockStripe({ ...transfer, amount_reversed: 200 });
  expect(await inspectStripeTransfer(input)).toMatchObject({
    status: "observed",
    amountReversed: 200,
  });
  mockStripe({ ...transfer, amount_reversed: 700, reversed: true });
  expect(await inspectStripeTransfer(input)).toMatchObject({
    status: "observed",
    amountReversed: 700,
  });
});

it("rejects mismatched identities, money, mode, reversal facts and unsafe config", async () => {
  for (const value of [
    { ...transfer, id: "tr_other" },
    { ...transfer, destination: "acct_other" },
    { ...transfer, source_transaction: "ch_other" },
    { ...transfer, livemode: true },
    { ...transfer, amount: 701 },
    { ...transfer, currency: "eur" },
    { ...transfer, metadata: { tancommerceMovementId: "movement-other" } },
    { ...transfer, transfer_group: "other" },
    { ...transfer, amount_reversed: 701 },
    { ...transfer, amount_reversed: 700, reversed: false },
  ]) {
    mockStripe(value);
    expect(await inspectStripeTransfer(input)).toEqual({ status: "unavailable" });
  }
  mockStripe(transfer, "acct_other");
  expect(await inspectStripeTransfer(input)).toEqual({ status: "unavailable" });
  expect(await inspectStripeTransfer({ ...input, secretKey: "sk_live_wrong" })).toEqual({
    status: "unavailable",
  });
});

it("finds an unknown transfer only after a complete bounded group scan", async () => {
  const calls: Array<string> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      calls.push(url.pathname);
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname === "/v1/transfers/tr_123") {
        return Response.json(transfer);
      }
      if (url.searchParams.has("starting_after")) {
        return Response.json({ object: "list", data: [transfer], has_more: false });
      }
      return Response.json({
        object: "list",
        data: [{ ...transfer, id: "tr_other", metadata: {} }],
        has_more: true,
      });
    }),
  );
  expect(await findStripeTransfer(input)).toEqual({
    status: "observed",
    transferId: "tr_123",
    amount: 700,
    currency: "USD",
    amountReversed: 0,
  });
  expect(calls.filter((entry) => entry === "/v1/transfers")).toHaveLength(2);
});

it("leaves absence, duplicates and incomplete searches unresolved", async () => {
  let data: Array<unknown> = [];
  let hasMore = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      return Response.json({ object: "list", data, has_more: hasMore });
    }),
  );
  expect(await findStripeTransfer(input)).toEqual({ status: "unavailable" });
  data = [transfer, { ...transfer, id: "tr_456" }];
  expect(await findStripeTransfer(input)).toEqual({ status: "unavailable" });
  data = [transfer];
  hasMore = true;
  expect(await findStripeTransfer(input)).toEqual({ status: "unavailable" });
});

it("redacts unavailable provider responses and never treats absence as failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("sk_test_fixture");
    }),
  );
  expect(await inspectStripeTransfer(input)).toEqual({ status: "unavailable" });
});

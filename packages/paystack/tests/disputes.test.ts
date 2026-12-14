import { describe, expect, it, vi } from "vite-plus/test";
import { createPaystackDisputeClient } from "../src/disputes.ts";

const scope = { marketplace: "market-a", account: "100043", environment: "test" } as const;
const expected = {
  disputeId: "2867",
  transactionId: "5991760",
  reference: "original-reference",
  amount: { amount: 39_100, currency: "NGN" },
};
const dispute = {
  id: 2867,
  domain: "test",
  status: "pending",
  updatedAt: "2026-01-02T03:04:05.000Z",
  transaction: {
    id: 5_991_760,
    domain: "test",
    reference: "original-reference",
    amount: 39_100,
    currency: "NGN",
  },
  customer: { email: "private@example.test" },
  messages: [{ body: "private dispute evidence" }],
};
function client(data: unknown = dispute, assertAccount = vi.fn(async () => true)) {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ status: true, data }));
  return {
    api: createPaystackDisputeClient({
      scope,
      apiKey: "sk_test_example",
      assertAccount,
      fetch: fetcher,
    }),
    fetcher,
    assertAccount,
  };
}

describe("Paystack dispute readback", () => {
  it("returns only a bound observation and never returns customer or evidence fields", async () => {
    const { api, fetcher, assertAccount } = client();
    const result = await api.inspect(expected);
    expect(result).toEqual({
      status: "observed",
      disputeId: "2867",
      providerStatus: "pending",
      updatedAt: "2026-01-02T03:04:05.000Z",
    });
    expect(assertAccount).toHaveBeenCalledWith(scope);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.paystack.co/dispute/2867",
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
    expect(JSON.stringify(result)).not.toContain("private");
  });
  it.each([
    { ...dispute, id: 2868 },
    { ...dispute, domain: "live" },
    { ...dispute, integration: 100_044 },
    { ...dispute, status: "archived" },
    { ...dispute, transaction: { ...dispute.transaction, id: 5_991_761 } },
    { ...dispute, transaction: { ...dispute.transaction, domain: "live" } },
    { ...dispute, transaction: { ...dispute.transaction, reference: "another" } },
    { ...dispute, transaction: { ...dispute.transaction, amount: 39_099 } },
    { ...dispute, transaction: { ...dispute.transaction, currency: "USD" } },
  ])("fails closed on a mismatched or unsupported response", async (data) => {
    expect(await client(data).api.inspect(expected)).toEqual({ status: "unresolved" });
  });
  it("does not request provider data without verified account ownership", async () => {
    const { api, fetcher } = client(
      dispute,
      vi.fn(async () => false),
    );
    expect(await api.inspect(expected)).toEqual({ status: "unresolved" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects invalid identity and redacts provider and network errors", async () => {
    const { api, fetcher } = client();
    expect(await api.inspect({ ...expected, disputeId: "../1" })).toEqual({ status: "unresolved" });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRejectedValueOnce(new Error("sk_test_example"));
    expect(await api.inspect(expected)).toEqual({ status: "unresolved" });
  });
});

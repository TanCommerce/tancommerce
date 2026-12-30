import { expect, it, vi } from "vite-plus/test";
import { createSandboxSellerRecovery } from "../scripts/stripe-sandbox-recovery.mts";

const input = {
  secretKey: "sk_test_fixture",
  account: "acct_platform",
  recipient: "acct_seller",
  transfer: "tr_123",
  charge: "ch_123",
  refund: "re_123",
  order: "order",
  request: "11111111-1111-4111-8111-111111111111",
  seller: "seller",
  group: `order-${"a".repeat(64)}`,
  amount: 4500,
  transferAmount: 4500,
  currency: "USD" as const,
};
function fixture(options: { wrongAccount?: boolean; live?: boolean; loseFirst?: boolean } = {}) {
  const posts: Array<{ key: string | null; body: string }> = [];
  let reversal:
    | {
        id: string;
        object: string;
        transfer: string;
        amount: number;
        currency: string;
        metadata: { tancommerceSandboxRecovery: string | null };
      }
    | undefined;
  const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/account") {
      return Response.json({
        id: options.wrongAccount ? "acct_other" : input.account,
        object: "account",
      });
    }
    if (path === "/v1/transfers/tr_123") {
      return Response.json({
        id: input.transfer,
        object: "transfer",
        livemode: options.live ?? false,
        destination: input.recipient,
        source_transaction: input.charge,
        transfer_group: input.group,
        amount: input.transferAmount,
        amount_reversed: 0,
        currency: "usd",
      });
    }
    if (path === "/v1/transfers/tr_123/reversals" && init?.method === "POST") {
      posts.push({
        key: new Headers(init.headers).get("idempotency-key"),
        body: String(init.body),
      });
      const form = new URLSearchParams(String(init.body));
      reversal = {
        id: "trr_123",
        object: "transfer_reversal",
        transfer: input.transfer,
        amount: input.amount,
        currency: "usd",
        metadata: { tancommerceSandboxRecovery: form.get("metadata[tancommerceSandboxRecovery]") },
      };
      if (options.loseFirst && posts.length === 1) {
        throw new Error("lost response");
      }
      return Response.json(reversal);
    }
    if (path === "/v1/transfers/tr_123/reversals/trr_123") {
      return Response.json(reversal);
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  return { request, posts };
}
it("refuses live keys and mismatched platform or transfer before writing", async () => {
  for (const options of [{ wrongAccount: true }, { live: true }]) {
    const { request, posts } = fixture(options);
    await expect(createSandboxSellerRecovery(input, request)).rejects.toThrow();
    expect(posts).toHaveLength(0);
  }
  const { request } = fixture();
  await expect(
    createSandboxSellerRecovery({ ...input, secretKey: "sk_live_fixture" }, request),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("retries uncertain submissions with identical idempotency and verifies the reversal", async () => {
  const { request, posts } = fixture({ loseFirst: true });
  const result = await createSandboxSellerRecovery(input, request);
  expect(result).toMatchObject({
    reversalId: "trr_123",
    binding: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(posts).toHaveLength(2);
  expect(posts[0]).toEqual(posts[1]);
  expect(posts[0]?.key).toContain(result.binding);
});

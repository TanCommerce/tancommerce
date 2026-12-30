import { createHash } from "node:crypto";
import { z } from "zod";

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9]+$`));
const inputSchema = z.strictObject({
  secretKey: z.string().regex(/^sk_test_[A-Za-z0-9]+$/),
  account: id("acct"),
  recipient: id("acct"),
  transfer: id("tr"),
  charge: id("ch"),
  refund: id("re"),
  order: z.string().min(1).max(256),
  request: z.uuid(),
  seller: z.string().min(1).max(256),
  group: z.string().regex(/^order-[a-f0-9]{64}$/),
  amount: z.int().positive(),
  transferAmount: z.int().positive(),
  currency: z.literal("USD"),
});
const transferSchema = z.object({
  id: id("tr"),
  object: z.literal("transfer"),
  livemode: z.literal(false),
  destination: id("acct"),
  source_transaction: id("ch"),
  transfer_group: z.string(),
  amount: z.int().positive(),
  amount_reversed: z.int().nonnegative(),
  currency: z.string(),
});
const reversalSchema = z.object({
  id: id("trr"),
  object: z.literal("transfer_reversal"),
  transfer: id("tr"),
  amount: z.int().positive(),
  currency: z.string(),
  metadata: z.record(z.string(), z.string()),
});

/** Sandbox acceptance only. A stable key permits retrying an uncertain response safely. */
export async function createSandboxSellerRecovery(
  value: z.infer<typeof inputSchema>,
  request: typeof fetch = fetch,
) {
  const input = inputSchema.parse(value);
  if (input.amount > input.transferAmount || input.account === input.recipient) {
    throw new Error("Invalid sandbox seller allocation.");
  }
  const binding = createHash("sha256")
    .update(
      JSON.stringify([
        "tancommerce-sandbox-seller-recovery-v1",
        input.account,
        input.order,
        input.request,
        input.refund,
        input.seller,
        input.transfer,
        input.amount,
        input.currency,
      ]),
    )
    .digest("hex");
  const headers = new Headers({ authorization: `Bearer ${input.secretKey}` });
  async function call(path: string, init?: RequestInit) {
    const response = await request(`https://api.stripe.com${path}`, {
      ...init,
      headers: init?.headers ?? headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error("Stripe sandbox request failed.");
    }
    return (await response.json()) as unknown;
  }
  const account = z
    .object({ id: id("acct"), object: z.literal("account") })
    .parse(await call("/v1/account"));
  if (account.id !== input.account) {
    throw new Error("Stripe sandbox platform mismatch.");
  }
  const transferPath = `/v1/transfers/${input.transfer}`;
  const transfer = transferSchema.parse(await call(transferPath));
  if (
    transfer.id !== input.transfer ||
    transfer.destination !== input.recipient ||
    transfer.source_transaction !== input.charge ||
    transfer.transfer_group !== input.group ||
    transfer.amount !== input.transferAmount ||
    transfer.currency !== "usd" ||
    transfer.amount_reversed !== 0
  ) {
    throw new Error("Stripe sandbox transfer mismatch.");
  }
  const postHeaders = new Headers(headers);
  postHeaders.set("idempotency-key", `tancommerce-sandbox-recovery-${binding}`);
  const body = new URLSearchParams({
    amount: String(input.amount),
    "metadata[tancommerceSandboxRecovery]": binding,
  });
  const submit = () =>
    call(`${transferPath}/reversals`, {
      method: "POST",
      headers: postHeaders,
      body,
    });
  let response: unknown;
  try {
    response = await submit();
  } catch {
    // Retry the identical request with the same Stripe idempotency key.
    response = await submit();
  }
  const reversal = reversalSchema.parse(response);
  const observed = reversalSchema.parse(await call(`${transferPath}/reversals/${reversal.id}`));
  for (const record of [reversal, observed]) {
    if (
      record.id !== reversal.id ||
      record.transfer !== input.transfer ||
      record.amount !== input.amount ||
      record.currency !== "usd" ||
      record.metadata.tancommerceSandboxRecovery !== binding
    ) {
      throw new Error("Stripe sandbox reversal readback mismatch.");
    }
  }
  return { reversalId: observed.id, binding };
}

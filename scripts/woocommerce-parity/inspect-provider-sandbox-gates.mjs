import { createPaystackHostedProvider } from "../../packages/paystack/src/hosted-provider.ts";

// Read-only inspection. Load test credentials with Node's --env-file option.
// Never print provider identifiers, credentials, or response bodies.
async function inspectPaystack() {
  const apiKey = process.env.PAYSTACK_SECRET_KEY;
  if (!apiKey?.startsWith("sk_test_")) {
    return { status: "test_credentials_unavailable" };
  }
  async function get(path) {
    const response = await fetch(`https://api.paystack.co${path}`, {
      headers: { authorization: `Bearer ${apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json();
    if (!response.ok || body.status !== true) {
      throw new Error("Provider read failed");
    }
    return body.data;
  }
  const list = await get("/subaccount?perPage=30");
  if (!Array.isArray(list)) {
    throw new Error("Invalid provider response");
  }
  const candidates = [];
  for (const entry of list.slice(0, 30)) {
    if (!/^ACCT_[a-zA-Z0-9]+$/.test(entry.subaccount_code)) {
      continue;
    }
    const detail = await get(`/subaccount/${entry.subaccount_code}`);
    if (
      detail.domain === "test" &&
      detail.currency === "NGN" &&
      Number.isSafeInteger(detail.integration)
    ) {
      candidates.push(detail);
    }
  }
  if (!candidates.length) {
    return { status: "no_test_scope", inspected: 0 };
  }
  const account = String(candidates[0].integration);
  const scope = { marketplace: "local-test", account, environment: "test" };
  const adapter = createPaystackHostedProvider({
    scope,
    apiKey,
    allowedCallbackOrigins: ["https://example.test"],
    webhook: { scheme: "current" },
    verifiedCurrencies: ["NGN"],
    assertAccount: async (value) => value.environment === "test" && value.account === account,
  });
  const statuses = [];
  for (const candidate of candidates.filter((item) => String(item.integration) === account)) {
    const result = await adapter.inspectSellerCapability({
      scope,
      subaccount: candidate.subaccount_code,
      currency: "NGN",
    });
    statuses.push(result.status);
  }
  return {
    status: "inspected",
    inspected: statuses.length,
    statuses,
    eligible: statuses.filter((s) => s === "active").length,
  };
}

try {
  const paystack = await inspectPaystack();
  const flutterwave = {
    status:
      process.env.FLUTTERWAVE_CLIENT_ID && process.env.FLUTTERWAVE_CLIENT_SECRET
        ? "credentials_present_unverified"
        : "v4_oauth_credentials_unavailable",
  };
  process.stdout.write(JSON.stringify({ readOnly: true, paystack, flutterwave }) + "\n");
} catch {
  process.stderr.write("Sandbox inspection failed. No writes were requested.\n");
  process.exitCode = 1;
}

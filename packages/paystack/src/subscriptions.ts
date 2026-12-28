import { isPaystackObject, readPaystackResponse } from "./response.ts";

export type PaystackSubscriptionBinding = {
  subscriptionCode: string;
  customerCode: string;
  planCode: string;
};

/** Resolve the binding from the authenticated shopper's server-owned billing record. */
export function createPaystackSubscriptionClient(options: {
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}) {
  const apiKey = options.apiKey.trim();
  if (!/^sk_(?:test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
    throw new Error("Paystack subscription credentials are invalid.");
  }
  const mode = apiKey.startsWith("sk_test_") ? "test" : "live";
  const request = options.fetch ?? globalThis.fetch;
  const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json" };
  async function get(path: string) {
    const response = await request(new URL(path, "https://api.paystack.co"), {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const result = await readPaystackResponse(response);
    if (result.status !== true || !isPaystackObject(result.data)) {
      throw new Error("Paystack subscription response is unavailable.");
    }
    return result.data;
  }

  async function readVerified(binding: PaystackSubscriptionBinding) {
    if (
      !/^SUB_[A-Za-z0-9]+$/.test(binding.subscriptionCode) ||
      !/^CUS_[A-Za-z0-9]+$/.test(binding.customerCode) ||
      !/^PLN_[A-Za-z0-9]+$/.test(binding.planCode)
    ) {
      throw new Error("Paystack subscription binding is invalid.");
    }
    const data = await get(`/subscription/${binding.subscriptionCode}`);
    const customer = "customer" in data ? data.customer : null;
    const plan = "plan" in data ? data.plan : null;
    if (
      !("subscription_code" in data) ||
      data.subscription_code !== binding.subscriptionCode ||
      data.domain !== mode ||
      !isPaystackObject(customer) ||
      !("customer_code" in customer) ||
      customer.customer_code !== binding.customerCode ||
      !isPaystackObject(plan) ||
      !("plan_code" in plan) ||
      plan.plan_code !== binding.planCode ||
      typeof data.status !== "string"
    ) {
      throw new Error("Paystack subscription does not match the billing record.");
    }
    return {
      status: data.status,
      emailToken: "email_token" in data ? data.email_token : undefined,
    };
  }

  async function read(binding: PaystackSubscriptionBinding) {
    const data = await readVerified(binding);
    return { status: data.status };
  }

  async function setEnabled(binding: PaystackSubscriptionBinding, enabled: boolean) {
    const current = await readVerified(binding);
    const stopped = current.status === "non-renewing" || current.status === "cancelled";
    if (enabled ? current.status === "active" : stopped) {
      return { status: current.status };
    }
    if (
      (enabled ? !stopped : current.status !== "active" && current.status !== "attention") ||
      typeof current.emailToken !== "string" ||
      !current.emailToken ||
      current.emailToken.length > 256
    ) {
      throw new Error("Paystack subscription change is unavailable.");
    }
    const action = enabled ? "enable" : "disable";
    const response = await request(new URL(`/subscription/${action}`, "https://api.paystack.co"), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ code: binding.subscriptionCode, token: current.emailToken }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const result = await readPaystackResponse(response);
    if (result.status !== true) {
      throw new Error("Paystack subscription change was rejected.");
    }
    const latest = await read(binding);
    if (
      enabled ? latest.status !== "active" : !["non-renewing", "cancelled"].includes(latest.status)
    ) {
      throw new Error("Paystack subscription change is unconfirmed.");
    }
    return latest;
  }

  return {
    read,
    enable: (binding: PaystackSubscriptionBinding) => setEnabled(binding, true),
    disable: (binding: PaystackSubscriptionBinding) => setEnabled(binding, false),
    async managementUrl(binding: PaystackSubscriptionBinding) {
      await read(binding);
      const data = await get(`/subscription/${binding.subscriptionCode}/manage/link`);
      const url = "link" in data && typeof data.link === "string" ? URL.parse(data.link) : null;
      if (
        url?.origin !== "https://paystack.com" ||
        !url.pathname.startsWith("/manage/subscriptions/") ||
        !url.searchParams.get("subscription_token")
      ) {
        throw new Error("Paystack returned an invalid subscription management link.");
      }
      return url.href;
    },
  };
}

export type FlutterwavePlanSubscriptionBinding = {
  subscriptionId: number;
  customerId: number;
  email: string;
  planId: number;
};

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matches(value: unknown, binding: FlutterwavePlanSubscriptionBinding) {
  if (
    !isObject(value) ||
    !("id" in value) ||
    value.id !== binding.subscriptionId ||
    !("plan" in value) ||
    value.plan !== binding.planId ||
    !("customer" in value) ||
    !isObject(value.customer) ||
    !("id" in value.customer) ||
    value.customer.id !== binding.customerId ||
    !("customer_email" in value.customer) ||
    value.customer.customer_email !== binding.email ||
    !("status" in value) ||
    (value.status !== "active" && value.status !== "cancelled")
  ) {
    return null;
  }
  return { status: value.status };
}

/** Flutterwave Payment Plans use v3 bearer credentials, independently of the v4 checkout client. */
export function createFlutterwaveV3PlanSubscriptionClient(options: {
  secretKey: string;
  fetch?: typeof globalThis.fetch;
}) {
  const secretKey = options.secretKey.trim();
  if (!/^FLWSECK(?:_TEST)?-[A-Za-z0-9-]+$/.test(secretKey)) {
    throw new Error("Flutterwave v3 subscription credentials are invalid.");
  }
  const request = options.fetch ?? globalThis.fetch;
  async function call(path: string, method: "GET" | "PUT") {
    const response = await request(new URL(path, "https://api.flutterwave.com"), {
      method,
      headers: { authorization: `Bearer ${secretKey}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error("Flutterwave subscription response is unavailable.");
    }
    const value: unknown = await response.json();
    if (
      !isObject(value) ||
      !("status" in value) ||
      value.status !== "success" ||
      !("data" in value)
    ) {
      throw new Error("Flutterwave subscription response is invalid.");
    }
    return value;
  }

  /** Pass an authenticated shopper's established provider binding. */
  async function read(binding: FlutterwavePlanSubscriptionBinding) {
    if (
      ![binding.subscriptionId, binding.customerId, binding.planId].every(
        (id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647,
      ) ||
      !/^[^\s@]+@[^\s@]+$/.test(binding.email) ||
      binding.email.length > 254
    ) {
      throw new Error("Flutterwave subscription binding is invalid.");
    }
    const query = new URLSearchParams({ email: binding.email, plan: String(binding.planId) });
    for (let page = 1; page <= 50; page += 1) {
      query.set("page", String(page));
      const response = await call(`/v3/subscriptions?${query}`, "GET");
      if (!Array.isArray(response.data)) {
        break;
      }
      const rows: Array<unknown> = response.data;
      const own = rows.map((row) => matches(row, binding)).find((match) => match !== null);
      if (own) {
        return own;
      }
      if (
        !("meta" in response) ||
        !isObject(response.meta) ||
        !("page_info" in response.meta) ||
        !isObject(response.meta.page_info) ||
        !("total_pages" in response.meta.page_info) ||
        typeof response.meta.page_info.total_pages !== "number" ||
        page >= response.meta.page_info.total_pages
      ) {
        break;
      }
    }
    throw new Error("Flutterwave subscription does not match the billing record.");
  }
  async function setActive(binding: FlutterwavePlanSubscriptionBinding, active: boolean) {
    const desired = active ? "active" : "cancelled";
    const existing = await read(binding);
    if (existing.status === desired) {
      return existing;
    }
    const action = active ? "activate" : "cancel";
    const response = await call(`/v3/subscriptions/${binding.subscriptionId}/${action}`, "PUT");
    if (matches(response.data, binding)?.status !== desired) {
      throw new Error("Flutterwave subscription change is unconfirmed.");
    }
    return { status: desired };
  }
  return {
    read,
    cancel: (binding: FlutterwavePlanSubscriptionBinding) => setActive(binding, false),
    activate: (binding: FlutterwavePlanSubscriptionBinding) => setActive(binding, true),
  };
}

import { expect, it, vi } from "vite-plus/test";
import { createPaystackSubscriptionClient } from "../src/subscriptions.ts";

const binding = {
  subscriptionCode: "SUB_ex",
  customerCode: "CUS_ex",
  planCode: "PLN_ex",
};
const stored = {
  subscription_code: binding.subscriptionCode,
  customer: { customer_code: binding.customerCode },
  plan: { plan_code: binding.planCode },
  domain: "test",
  status: "active",
};
const url = "https://paystack.com/manage/subscriptions/ex?subscription_token=fixture";

it("opens Paystack management only for a matching customer, plan and environment", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ status: true, data: stored }))
    .mockResolvedValueOnce(Response.json({ status: true, data: { link: url } }))
    .mockResolvedValueOnce(Response.json({ status: true, data: { ...stored, domain: "live" } }));
  const client = createPaystackSubscriptionClient({ apiKey: "sk_test_fixture", fetch });
  await expect(client.managementUrl(binding)).resolves.toBe(url);
  expect(String(fetch.mock.calls[1]?.[0])).toBe(
    "https://api.paystack.co/subscription/SUB_ex/manage/link",
  );
  await expect(client.managementUrl(binding)).rejects.toThrow("does not match");
  expect(fetch).toHaveBeenCalledTimes(3);
});

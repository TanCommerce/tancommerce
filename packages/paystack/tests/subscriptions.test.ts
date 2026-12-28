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

const subscriptionResponse = (status: string) =>
  Response.json({ status: true, data: { ...stored, status, email_token: "private-token" } });
const accepted = () => Response.json({ status: true });

it("uses only the token on the verified record and confirms disable and enable", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(subscriptionResponse("active"))
    .mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(subscriptionResponse("non-renewing"))
    .mockResolvedValueOnce(subscriptionResponse("non-renewing"))
    .mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(subscriptionResponse("active"))
    .mockResolvedValueOnce(subscriptionResponse("active"));

  const client = createPaystackSubscriptionClient({ apiKey: "sk_test_fixture", fetch });
  await expect(client.disable(binding)).resolves.toEqual({ status: "non-renewing" });
  await expect(client.enable(binding)).resolves.toEqual({ status: "active" });
  await expect(client.enable(binding)).resolves.toEqual({ status: "active" });
  const writes = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(writes.map(([target]) => String(target))).toEqual([
    "https://api.paystack.co/subscription/disable",
    "https://api.paystack.co/subscription/enable",
  ]);
  expect(writes.map(([, init]) => init?.body)).toEqual([
    JSON.stringify({ code: "SUB_ex", token: "private-token" }),
    JSON.stringify({ code: "SUB_ex", token: "private-token" }),
  ]);
});

it("fails before a write when the verified subscription has no email token", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ status: true, data: stored }));
  const client = createPaystackSubscriptionClient({ apiKey: "sk_test_fixture", fetch });
  await expect(client.disable(binding)).rejects.toThrow("change is unavailable");
  expect(fetch).toHaveBeenCalledTimes(1);
});

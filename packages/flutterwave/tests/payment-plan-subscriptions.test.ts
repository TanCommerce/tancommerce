import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveV3PlanSubscriptionClient } from "../src/payment-plan-subscriptions.ts";

const binding = { subscriptionId: 1, customerId: 2, planId: 3, email: "shopper@example.test" };
const record = {
  id: 1,
  customer: { id: 2, customer_email: binding.email },
  plan: 3,
  status: "active",
};
const cancelled = { ...record, status: "cancelled" };

it("checks the customer and plan before cancellation and skips a repeated cancellation", async () => {
  const list = (item: typeof record) => Response.json({ status: "success", data: [item] });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(list({ ...record, customer: { ...record.customer, id: 99 } }))
    .mockResolvedValueOnce(list(record))
    .mockResolvedValueOnce(Response.json({ status: "success", data: cancelled }))
    .mockResolvedValueOnce(list(cancelled));
  const client = createFlutterwaveV3PlanSubscriptionClient({
    secretKey: "FLWSECK_TEST-fixture-X",
    fetch,
  });

  await expect(client.cancel(binding)).rejects.toThrow("does not match");
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(client.cancel(binding)).resolves.toEqual({ status: "cancelled" });
  expect(String(fetch.mock.calls[2]?.[0])).toBe(
    "https://api.flutterwave.com/v3/subscriptions/1/cancel",
  );
  expect(fetch.mock.calls[2]?.[1]?.method).toBe("PUT");
  await expect(client.cancel(binding)).resolves.toEqual({ status: "cancelled" });
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("reactivates a verified cancelled subscription and skips the write once active", async () => {
  const list = (item: typeof record) => Response.json({ status: "success", data: [item] });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(list(cancelled))
    .mockResolvedValueOnce(Response.json({ status: "success", data: record }))
    .mockResolvedValueOnce(list(record));
  const client = createFlutterwaveV3PlanSubscriptionClient({
    secretKey: "FLWSECK_TEST-fixture-X",
    fetch,
  });
  await expect(client.activate(binding)).resolves.toEqual({ status: "active" });
  expect(String(fetch.mock.calls[1]?.[0])).toBe(
    "https://api.flutterwave.com/v3/subscriptions/1/activate",
  );
  expect(fetch.mock.calls[1]?.[1]?.method).toBe("PUT");
  await expect(client.activate(binding)).resolves.toEqual({ status: "active" });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not confirm cancellation when the sandbox returns a successful HTTP response with HTML", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ status: "success", data: [record] }))
    .mockResolvedValueOnce(
      new Response("<html><title>Flutterwave</title></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    )
    .mockResolvedValueOnce(Response.json({ status: "success", data: [record] }));
  const client = createFlutterwaveV3PlanSubscriptionClient({
    secretKey: "FLWSECK_TEST-fixture-X",
    fetch,
  });

  await expect(client.cancel(binding)).rejects.toThrow();
  await expect(client.read(binding)).resolves.toEqual({ status: "active" });
});

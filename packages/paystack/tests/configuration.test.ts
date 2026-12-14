import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;

it("checks Paystack credentials with a read-only request and returns no account data", async () => {
  const fetcher = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json({ status: true, data: { payment_session_timeout: 30 } })),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_secret",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });

  const result = await client.checkConnection();
  expect(result).toEqual({ status: "authenticated" });
  expect(JSON.stringify(result)).not.toContain("sk_test_secret");
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe("https://api.paystack.co/integration/payment_session_timeout");
  expect(request).toMatchObject({ method: "GET", redirect: "error" });
  expect(request?.body).toBeUndefined();
  expect(new Headers(request?.headers).get("authorization")).toBe("Bearer sk_test_secret");
});

it("redacts denied credentials and rejects malformed probe responses", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_secret",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });

  fetcher.mockRejectedValueOnce(new Error("sk_test_secret"));
  await expect(client.checkConnection()).rejects.toThrow(
    "Paystack connection could not be verified",
  );
  fetcher.mockResolvedValueOnce(
    Response.json({ status: true, data: { payment_session_timeout: -1 } }),
  );
  await expect(client.checkConnection()).rejects.toThrow(
    "Paystack connection could not be verified",
  );
  fetcher.mockResolvedValueOnce(
    Response.json({ status: true, data: { payment_session_timeout: 30.5 } }),
  );
  await expect(client.checkConnection()).rejects.toThrow(
    "Paystack connection could not be verified",
  );
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("rejects missing credentials before a network request", () => {
  const fetcher = vi.fn<typeof fetch>();
  expect(() =>
    createPaystackHostedClient({
      scope,
      apiKey: "",
      allowedCallbackOrigins: ["https://shop.example"],
      fetch: fetcher,
    }),
  ).toThrow("Invalid Paystack account configuration");
  expect(fetcher).not.toHaveBeenCalled();
});

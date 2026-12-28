import { expect, it, vi } from "vite-plus/test";
import { listPaystackSellerPayoutCountries } from "../src/index.ts";

const apiKey = "sk_test_fixture";
const balance = (...currencies: Array<string>) =>
  Response.json({ status: true, data: currencies.map((currency) => ({ currency })) });

it.each([
  ["GHS", "GH"],
  ["KES", "KE"],
  ["NGN", "NG"],
  ["ZAR", "ZA"],
])("reads %s as the active account payout country", async (currency, country) => {
  const fetch = vi.fn(async () => balance(currency.toLowerCase(), "USD", currency));
  await expect(listPaystackSellerPayoutCountries({ apiKey, fetch })).resolves.toEqual([country]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://api.paystack.co/balance",
    expect.objectContaining({
      method: "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}` },
    }),
  );
});

it("closes intake for a missing or ambiguous local country", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(balance("USD"))
    .mockResolvedValueOnce(balance("KES", "NGN"));
  await expect(listPaystackSellerPayoutCountries({ apiKey, fetch })).resolves.toEqual([]);
  await expect(listPaystackSellerPayoutCountries({ apiKey, fetch })).resolves.toEqual([]);
});

it("rejects a failed or malformed read without including provider details", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("private details", { status: 403 }))
    .mockResolvedValueOnce(Response.json({ status: true, data: [{ currency: "NGN" }, null] }));
  for (let request = 0; request < 2; request++) {
    await expect(listPaystackSellerPayoutCountries({ apiKey, fetch })).rejects.toThrow(
      /^Paystack payout country discovery is unavailable$/,
    );
  }
});

import { afterEach, expect, it, vi } from "vite-plus/test";
import { listStripeSellerPayoutCountries } from "../src/payment-provider/index.ts";

afterEach(() => vi.unstubAllGlobals());

it("checks every Stripe Country Specs page against the platform's payout policy", async () => {
  const fetch = vi.fn(async (input: string | Request | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(request.method).toBe("GET");
    expect(url.origin + url.pathname).toBe("https://api.stripe.com/v1/country_specs");
    const cursor = url.searchParams.get("starting_after");
    expect(cursor).toBe(fetch.mock.calls.length === 1 ? null : "US");
    return Response.json({
      object: "list",
      url: "/v1/country_specs",
      has_more: !cursor,
      data: (cursor ? ["GB"] : ["CA", "US"]).map((id) => ({ id, object: "country_spec" })),
    });
  });
  vi.stubGlobal("fetch", fetch);

  await expect(
    listStripeSellerPayoutCountries({
      secretKey: "sk_test_fixture",
      allowedCountries: ["us", "GB", "US", "NG"],
    }),
  ).resolves.toEqual(["GB", "US"]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("uses no provider calls for a closed platform payout policy", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(
    listStripeSellerPayoutCountries({ secretKey: "sk_test_fixture", allowedCountries: [] }),
  ).resolves.toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

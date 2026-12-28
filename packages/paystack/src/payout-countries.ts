import { isPaystackObject, readPaystackResponse } from "./response.ts";

const countryByCurrency = new Map([
  ["GHS", "GH"],
  ["KES", "KE"],
  ["NGN", "NG"],
  ["ZAR", "ZA"],
]);

/** Identify the local payout country from the active account's balance currencies. */
export async function listPaystackSellerPayoutCountries(options: {
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}) {
  if (!/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/.test(options.apiKey)) {
    throw new Error("Invalid Paystack payout country configuration");
  }

  try {
    const fetcher = options.fetch ?? globalThis.fetch;
    const response = await fetcher("https://api.paystack.co/balance", {
      method: "GET",
      headers: { authorization: `Bearer ${options.apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const result = await readPaystackResponse(response);
    if (result.status !== true || !Array.isArray(result.data)) {
      throw new Error("Invalid balance response");
    }
    const countries = new Set<string>();
    for (const row of result.data as ReadonlyArray<unknown>) {
      if (!isPaystackObject(row) || typeof row.currency !== "string") {
        throw new Error("Invalid balance currency");
      }
      const country = countryByCurrency.get(row.currency.toUpperCase());
      if (country) {
        countries.add(country);
      }
    }
    return countries.size === 1 ? [...countries] : [];
  } catch {
    throw new Error("Paystack payout country discovery is unavailable");
  }
}

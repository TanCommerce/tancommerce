import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveTokenSource } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant-one", environment: "test" } as const;

it("checks Flutterwave OAuth credentials without returning the token", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ access_token: "sensitive-token", token_type: "Bearer", expires_in: 600 }),
  );
  const source = createFlutterwaveTokenSource({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });

  const { checkConnection } = source;
  expect(await checkConnection()).toEqual({ status: "authenticated" });
  expect(JSON.stringify(await source.checkConnection())).not.toContain("sensitive-token");
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe("https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token");
  expect(request).toMatchObject({ method: "POST", redirect: "error" });
  expect(new Headers(request?.headers).get("content-type")).toBe(
    "application/x-www-form-urlencoded",
  );
});

it("redacts authentication failures and rejects missing credentials before networking", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const source = createFlutterwaveTokenSource({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });
  fetcher.mockRejectedValueOnce(new Error("fixture-secret"));
  await expect(source.checkConnection()).rejects.toThrow("Flutterwave authentication unavailable");
  expect(() =>
    createFlutterwaveTokenSource({
      scope,
      clientId: "fixture-id",
      clientSecret: "",
      fetch: fetcher,
    }),
  ).toThrow("Flutterwave authentication is not configured");
  expect(fetcher).toHaveBeenCalledOnce();
});

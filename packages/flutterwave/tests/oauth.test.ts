import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveTokenSource } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant-one", environment: "test" } as const;
const response = { access_token: "fixture-token", token_type: "Bearer", expires_in: 600 };

it("requests a scoped v4 access token once for concurrent calls and caches it safely", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
  const source = createFlutterwaveTokenSource({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });
  expect(await Promise.all([source.getToken(), source.getToken()])).toEqual([
    "fixture-token",
    "fixture-token",
  ]);
  expect(await source.getToken()).toBe("fixture-token");
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe("https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(new URLSearchParams(String(init?.body))).toEqual(
    new URLSearchParams({
      client_id: "fixture-id",
      client_secret: "fixture-secret",
      grant_type: "client_credentials",
    }),
  );
});

it("refreshes before expiration and keeps separate configured accounts isolated", async () => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
    const first = createFlutterwaveTokenSource({
      scope,
      clientId: "one",
      clientSecret: "secret-one",
      fetch: fetcher,
    });
    const second = createFlutterwaveTokenSource({
      scope: { ...scope, account: "merchant-two", environment: "live" },
      clientId: "two",
      clientSecret: "secret-two",
      fetch: fetcher,
    });
    await first.getToken();
    await second.getToken();
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(541_000);
    await first.getToken();
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("redacts malformed, expired, oversized and failed responses and allows a later retry", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const source = createFlutterwaveTokenSource({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });
  for (const bad of [
    { ...response, token_type: "Basic" },
    { ...response, expires_in: 60 },
    { ...response, access_token: "token\nheader" },
    { ...response, access_token: "x".repeat(70_000) },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(bad));
    await expect(source.getToken()).rejects.toThrow("Flutterwave authentication unavailable");
  }
  fetcher.mockRejectedValueOnce(new Error("fixture-secret"));
  await expect(source.getToken()).rejects.toThrow("Flutterwave authentication unavailable");
  fetcher.mockResolvedValueOnce(Response.json(response));
  expect(await source.getToken()).toBe("fixture-token");
});

it("rejects invalid scope and credentials before any network request", () => {
  const fetcher = vi.fn<typeof fetch>();
  expect(() =>
    createFlutterwaveTokenSource({
      scope: { ...scope, account: "" },
      clientId: "id",
      clientSecret: "secret",
      fetch: fetcher,
    }),
  ).toThrow();
  expect(() =>
    createFlutterwaveTokenSource({
      scope,
      clientId: "id",
      clientSecret: "\nsecret",
      fetch: fetcher,
    }),
  ).toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it("never returns an already stale token after a delayed response or refresh failure", async () => {
  vi.useFakeTimers();
  try {
    let deliver: ((response: Response) => void) | undefined;
    const fetcher = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    const source = createFlutterwaveTokenSource({
      scope,
      clientId: "id",
      clientSecret: "secret",
      fetch: fetcher,
    });
    const delayed = source.getToken();
    vi.advanceTimersByTime(541_000);
    deliver?.(Response.json(response));
    await expect(delayed).rejects.toThrow("Flutterwave authentication unavailable");
    fetcher.mockResolvedValueOnce(Response.json(response));
    expect(await source.getToken()).toBe("fixture-token");
    vi.advanceTimersByTime(541_000);
    fetcher.mockRejectedValueOnce(new Error("secret"));
    await expect(source.getToken()).rejects.toThrow("Flutterwave authentication unavailable");
  } finally {
    vi.useRealTimers();
  }
});

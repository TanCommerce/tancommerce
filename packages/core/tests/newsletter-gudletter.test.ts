import { afterEach, expect, it, vi } from "vite-plus/test";
import { createGudLetterNewsletterSubscriber } from "../src/newsletter-gudletter.ts";

const email = "subscriber@example.test";
const publicationId = "11000000-0000-4000-8000-000000000001";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(["subscriptions", "contacts"] as const)(
  "submits to the authenticated %s API",
  async (mode) => {
    const send = vi.fn(async () => Response.json({ status: "pending" }, { status: 202 }));
    vi.stubGlobal("fetch", send);
    const subscribe = createGudLetterNewsletterSubscriber({
      mode,
      publicationId,
      apiKey: "fixture-key",
    });
    await subscribe({ email });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      mode === "subscriptions"
        ? "https://gudletter.com/api/v1/subscriptions"
        : "https://gudletter.com/api/v1/publications/" + publicationId + "/contacts",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: expect.objectContaining({ authorization: "Bearer fixture-key" }),
        body: JSON.stringify({
          email,
          source: "website",
          ...(mode === "subscriptions" ? { publicationId } : null),
        }),
      }),
    );
  },
);

it("waits for the public form and retries a rotated token once with the same idempotency key", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn<(url: URL, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ token: "first", waitMs: 2500 }))
    .mockResolvedValueOnce(
      Response.json({ code: "retry", token: "second", waitMs: 500 }, { status: 400 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", send);
  const subscribe = createGudLetterNewsletterSubscriber({
    mode: "form",
    formUrl: "https://gudletter.com/f/community",
  });
  const delivered = subscribe({ email });
  await vi.advanceTimersByTimeAsync(2499);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(500);
  await delivered;
  expect(send).toHaveBeenCalledTimes(3);
  const calls = send.mock.calls;
  expect(calls.map(([endpoint]) => endpoint.href)).toEqual(
    Array.from({ length: 3 }, () => "https://gudletter.com/f/community/json"),
  );
  expect(calls[1]?.[1].body).toBe(JSON.stringify({ email, token: "first" }));
  expect(calls[2]?.[1].body).toBe(JSON.stringify({ email, token: "second" }));
  const first = new Headers(calls[1]?.[1].headers);
  const retry = new Headers(calls[2]?.[1].headers);
  expect(first.get("idempotency-key")).toBeTruthy();
  expect(retry.get("idempotency-key")).toBe(first.get("idempotency-key"));
  expect(first.has("authorization")).toBe(false);
});

it("rejects non-GudLetter URLs and never retries an authenticated API error", async () => {
  expect(() =>
    createGudLetterNewsletterSubscriber({
      mode: "form",
      formUrl: "https://gudletter.com.example.test/f/community",
    }),
  ).toThrow(TypeError);
  const send = vi.fn(async () => Response.json({ error: "private" }, { status: 429 }));
  vi.stubGlobal("fetch", send);
  const subscribe = createGudLetterNewsletterSubscriber({
    mode: "contacts",
    publicationId,
    apiKey: "fixture-key",
  });
  await expect(subscribe({ email })).rejects.toThrow("GudLetter did not accept the signup.");
  expect(send).toHaveBeenCalledTimes(1);
});

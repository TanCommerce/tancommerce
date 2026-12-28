import { expect, it, vi } from "vite-plus/test";
import {
  createNewsletterSignupHandler,
  createNewsletterWebhookSubscriber,
} from "../src/newsletter.ts";

const origin = "https://shop.example.test";

function request(input: object, overrideOrigin = origin) {
  return new Request(origin + "/newsletter", {
    method: "POST",
    headers: { origin: overrideOrigin, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

it("requires newsletter consent and acknowledges enrollment without disclosing subscriber state", async () => {
  const subscribe = vi.fn(async () => {});
  const handle = createNewsletterSignupHandler({ origin, admit: () => true, subscribe });
  expect((await handle(request({ email: "shopper@example.test" }))).status).toBe(400);
  expect((await handle(request({ email: "shopper@example.test", consent: false }))).status).toBe(
    400,
  );
  expect((await handle(request({ email: "shopper", consent: true }))).status).toBe(400);
  expect(
    (
      await handle(
        request({ email: "shopper@example.test", consent: true }, "https://elsewhere.example"),
      )
    ).status,
  ).toBe(403);
  expect(subscribe).not.toHaveBeenCalled();

  const success = await handle(request({ email: " shopper@example.test ", consent: true }));
  expect(success.status).toBe(202);
  expect(success.headers.get("cache-control")).toBe("private, no-store");
  expect(await success.json()).toEqual({ status: "accepted" });
  expect(subscribe).toHaveBeenCalledExactlyOnceWith({ email: "shopper@example.test" });

  const bot = await handle(request({ website: "spam", email: "bot@example.test", consent: true }));
  expect(bot.status).toBe(202);
  expect(await bot.json()).toEqual({ status: "accepted" });
  expect(subscribe).toHaveBeenCalledTimes(1);
});

it("redirects native forms only to the configured local route without putting addresses in URLs", async () => {
  const subscribe = vi.fn(async () => {});
  const handle = createNewsletterSignupHandler({
    origin,
    returnTo: "/#newsletter",
    admit: () => true,
    subscribe,
  });
  const response = await handle(
    new Request(origin + "/newsletter", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({
        email: "shopper@example.test",
        consent: "on",
        returnTo: "https://elsewhere.example",
      }),
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(origin + "/?newsletter=accepted#newsletter");
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(() =>
    createNewsletterSignupHandler({
      origin,
      returnTo: "//elsewhere.example",
      admit: () => true,
      subscribe,
    }),
  ).toThrow(TypeError);
});

it("fails safely when admission, payload bounds or provider availability prevent signup", async () => {
  const subscribe = vi.fn(async () => {
    throw new Error("provider private detail");
  });
  const valid = { email: "shopper@example.test", consent: true };
  const disabled = createNewsletterSignupHandler({ origin, admit: () => true });
  expect((await disabled(request(valid))).status).toBe(503);
  const limited = createNewsletterSignupHandler({ origin, admit: () => false, subscribe });
  expect((await limited(request(valid))).status).toBe(429);
  const handle = createNewsletterSignupHandler({ origin, admit: () => true, subscribe });
  expect((await handle(request({ ...valid, website: "a".repeat(5000) }))).status).toBe(413);
  expect(subscribe).not.toHaveBeenCalled();
  const failed = await handle(request(valid));
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ status: "unavailable" });
});

it("delivers only the approved address to the configured HTTPS webhook", async () => {
  const forward = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", forward);
  try {
    const subscribe = createNewsletterWebhookSubscriber({
      endpoint: "https://newsletter.example.test/subscribe",
      bearerToken: "fixture-token",
    });
    const handle = createNewsletterSignupHandler({ origin, admit: () => true, subscribe });
    expect(
      (
        await handle(
          request({
            consent: true,
            email: "shopper@example.test",
            endpoint: "https://other.example.test",
          }),
        )
      ).status,
    ).toBe(202);
    expect(forward).toHaveBeenCalledExactlyOnceWith(
      new URL("https://newsletter.example.test/subscribe"),
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        body: JSON.stringify({ email: "shopper@example.test" }),
        headers: new Headers({
          authorization: "Bearer fixture-token",
          "content-type": "application/json",
        }),
      }),
    );
    expect(() =>
      createNewsletterWebhookSubscriber({ endpoint: "http://newsletter.example.test" }),
    ).toThrow(TypeError);
  } finally {
    vi.unstubAllGlobals();
  }
});

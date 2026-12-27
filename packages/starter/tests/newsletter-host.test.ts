import { expect, it, vi } from "vite-plus/test";
import {
  configureNewsletter,
  hasNewsletter,
  subscribeToNewsletter,
} from "../src/newsletter.server.ts";

const origin = "https://shop.example.test";

const request = () =>
  new Request(origin + "/newsletter", {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({ email: "shopper@example.test", consent: "on" }),
  });
it("only enables the storefront signup when a host has configured both origin and provider", async () => {
  await hasNewsletter();
  const subscribe = vi.fn(async () => {});
  try {
    configureNewsletter(undefined, { admit: () => true, subscribe });
    expect(await hasNewsletter()).toBe(false);
    expect((await subscribeToNewsletter(request())).status).toBe(503);
    expect(subscribe).not.toHaveBeenCalled();

    configureNewsletter(origin, { admit: () => true, subscribe });
    expect(await hasNewsletter()).toBe(true);
    const result = await subscribeToNewsletter(request());
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe(origin + "/newsletter?newsletter=accepted");
    expect(subscribe).toHaveBeenCalledExactlyOnceWith({ email: "shopper@example.test" });
  } finally {
    configureNewsletter(undefined);
  }
});

import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  guest,
  getQuoteVersion,
  op,
  owner,
  setItem,
  staff,
  start,
  viewer,
} from "./checkout-fixture.ts";
import { guestCheckoutSettings } from "../src/guest-checkout-settings.ts";
import { z } from "zod";

function save(enabled: boolean, version = "0", token = staff) {
  return op("tancommerceSaveGuestCheckoutSettings", {
    token,
    method: "POST",
    input: { guestCheckoutEnabled: enabled, expectedVersion: version },
  });
}

it("requires a host-resolved account after guest checkout is disabled", async () => {
  await setItem(guest, "sand", 1);
  await setItem(owner, "sand", 1);
  const version = await getQuoteVersion(guest);
  const confirmed = await confirm(guest, version, randomUUID(), "guest@example.test");
  expect(confirmed.status).toBe(200);
  const id = z.object({ result: z.object({ id: z.string() }) }).parse(await confirmed.json())
    .result.id;
  expect((await save(false)).status).toBe(200);
  const quote = await op("tancommerceGetCheckoutQuote", { token: guest });
  expect(quote.status).toBe(403);
  expect(await quote.json()).toMatchObject({ error: { details: { reason: "ACCOUNT_REQUIRED" } } });
  expect((await confirm(guest, version, randomUUID(), "guest@example.test")).status).toBe(403);
  expect((await start(guest, id)).status).toBe(403);
  expect(
    (
      await op("tancommerceStartProviderCheckout", {
        token: guest,
        method: "POST",
        input: { checkoutId: id, customerEmail: "guest@example.test" },
      })
    ).status,
  ).toBe(403);
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(200);
  expect((await save(true, "1")).status).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", { token: guest })).status).toBe(200);
});

it("protects policy changes and rejects stale or forged settings", async () => {
  expect((await op("tancommerceGetGuestCheckoutSettings", { token: viewer })).status).toBe(403);
  expect((await save(false, "0", viewer)).status).toBe(403);
  expect(
    (
      await op("tancommerceSaveGuestCheckoutSettings", {
        token: staff,
        method: "POST",
        input: { guestCheckoutEnabled: false, expectedVersion: "0", actor: "account" },
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect((await save(false)).status).toBe(200);
  expect((await save(true)).status).toBe(409);
  expect(guestCheckoutSettings(null)).toEqual({ guestCheckoutEnabled: true, version: "0" });
  expect(() =>
    guestCheckoutSettings({
      doc: { key: "guest_checkout_enabled", valueJson: "no", published: true, _revision: 1 },
      deletedAt: null,
    }),
  ).toThrow();
});

import { randomUUID } from "node:crypto";
import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  confirm,
  getQuoteVersion,
  op,
  owner,
  setItem,
  staff,
  start,
  viewer,
} from "./checkout-fixture.ts";

function save(
  policy: { mode: string; countries: Array<string> },
  expectedVersion = "0",
  token = staff,
) {
  return op("tancommerceSaveSellingCountriesSettings", {
    token,
    method: "POST",
    input: { policy, expectedVersion },
  });
}

function setCountry(country: string) {
  return op("tancommerceSetCheckoutBillingDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country } },
  });
}

it("enforces billing countries at quote and confirmation after policy changes", async () => {
  await setItem(owner, "sand", 1);
  const oldVersion = await getQuoteVersion(owner);
  const saved = await save({ mode: "include", countries: ["us", "CA"] });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({
    result: { mode: "include", countries: ["US", "CA"], version: "1" },
  });
  const missing = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(missing.status).toBe(409);
  expect(await missing.json()).toMatchObject({
    error: { details: { reason: "SELLING_COUNTRY_REQUIRED" } },
  });
  expect((await confirm(owner, oldVersion, randomUUID())).status).toBe(409);

  expect((await setCountry("GB")).status).toBe(200);
  const denied = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(denied.status).toBe(409);
  expect(await denied.json()).toMatchObject({
    error: { details: { reason: "SELLING_COUNTRY_UNAVAILABLE" } },
  });
  expect((await setCountry("US")).status).toBe(200);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const confirmed = await confirm(owner, version, requestId);
  expect(confirmed.status).toBe(200);
  const checkout = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json()).result;
  expect((await save({ mode: "exclude", countries: ["US"] }, "1")).status).toBe(200);
  expect((await confirm(owner, version, requestId)).status).toBe(409);
  const blockedStart = await start(owner, checkout.id);
  expect(blockedStart.status).toBe(409);
  expect(await blockedStart.json()).toMatchObject({
    error: { details: { reason: "SELLING_COUNTRY_UNAVAILABLE" } },
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);
  expect((await setCountry("CA")).status).toBe(200);
  expect((await start(owner, checkout.id)).status).toBe(409);
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(200);
});

it("restricts settings to staff and rejects invalid or stale policies", async () => {
  expect((await op("tancommerceGetSellingCountriesSettings", { token: viewer })).status).toBe(403);
  expect((await save({ mode: "include", countries: ["US"] }, "0", viewer)).status).toBe(403);
  for (const policy of [
    { mode: "include", countries: [] },
    { mode: "all", countries: ["US"] },
    { mode: "exclude", countries: ["US", "us"] },
    { mode: "include", countries: ["ZZ"] },
  ]) {
    expect((await save(policy)).status).toBeGreaterThanOrEqual(400);
  }
  expect(await (await getStorage()).getDocument("store_settings", "selling-countries")).toBeNull();
  expect((await save({ mode: "exclude", countries: ["US"] })).status).toBe(200);
  expect((await save({ mode: "all", countries: [] })).status).toBe(409);
});

import { expect, it } from "vite-plus/test";
import { getStorage } from "@tanstack/cms-core/server";
import {
  currencyPresentationSchema,
  defaultCurrencyPresentation,
  formatPresentedMoney,
} from "../src/currency-presentation.ts";
import { loadCurrencyPresentation } from "../src/store-currency-presentation.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("formats authoritative minor units without changing amounts or currencies", () => {
  const value = { currency: "EUR", amount: 123_456 };
  const settings = {
    position: "right_space" as const,
    decimalSeparator: "," as const,
    groupSeparator: "." as const,
    fractionDigits: 2,
  };
  expect(formatPresentedMoney(value, settings)).toBe("1.234,56 €");
  expect(formatPresentedMoney({ ...value, amount: -123_456 }, settings)).toBe("-1.234,56 €");
  expect(formatPresentedMoney(value, { ...settings, fractionDigits: 0 })).toBe("1.234,56 €");
  expect(
    formatPresentedMoney({ currency: "JPY", amount: 1234 }, { ...settings, fractionDigits: 0 }, 0),
  ).toBe("1.234 ¥");
  expect(
    formatPresentedMoney(
      { currency: "USD", amount: Number.MAX_SAFE_INTEGER },
      defaultCurrencyPresentation,
    ),
  ).toBe("$90,071,992,547,409.91");
  expect(value).toEqual({ currency: "EUR", amount: 123_456 });
  expect(currencyPresentationSchema.safeParse({ ...settings, groupSeparator: "," }).success).toBe(
    false,
  );
  expect(() => formatPresentedMoney({ currency: "USD", amount: 1.5 }, settings)).toThrow();
});

it("saves staff settings with revision checks and exposes only public display preferences", async () => {
  const initial = await op("tancommerceGetCurrencyPresentationSettings", { token: staff });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toEqual({
    result: { settings: defaultCurrencyPresentation, version: "0" },
  });
  const settings = {
    position: "right_space",
    decimalSeparator: ",",
    groupSeparator: ".",
    fractionDigits: 2,
  };
  const saved = await op("tancommerceSaveCurrencyPresentationSettings", {
    token: staff,
    method: "POST",
    input: { settings, expectedVersion: "0" },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { settings, version: "1" } });
  const stale = await op("tancommerceSaveCurrencyPresentationSettings", {
    token: staff,
    method: "POST",
    input: { settings, expectedVersion: "0" },
  });
  expect(stale.status).toBe(409);
  expect(await (await op("tancommerceGetCurrencyPresentation")).json()).toEqual({
    result: settings,
  });
  expect(await loadCurrencyPresentation(await getStorage())).toEqual({ settings, version: "1" });
});

it("rejects unauthorized and invalid writes", async () => {
  expect((await op("tancommerceGetCurrencyPresentationSettings")).status).toBe(403);
  expect((await op("tancommerceGetCurrencyPresentationSettings", { token: viewer })).status).toBe(
    403,
  );
  const denied = await op("tancommerceSaveCurrencyPresentationSettings", {
    token: viewer,
    method: "POST",
    input: { settings: defaultCurrencyPresentation, expectedVersion: "0" },
  });
  expect(denied.status).toBe(403);
  const invalid = await op("tancommerceSaveCurrencyPresentationSettings", {
    token: staff,
    method: "POST",
    input: {
      settings: { ...defaultCurrencyPresentation, groupSeparator: "." },
      expectedVersion: "0",
    },
  });
  expect(invalid.status).toBeGreaterThanOrEqual(400);
});

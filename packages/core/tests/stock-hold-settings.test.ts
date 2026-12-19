import { getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { storeSettingsCollection } from "../src/collections/index.ts";
import {
  STORE_STOCK_HOLD_SETTING_ID,
  STORE_STOCK_HOLD_SETTING_KEY,
} from "../src/stock-hold-schema.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reads the WooCommerce default and saves a private hold policy with a revision check", async () => {
  const initial = await op("tancommerceGetStockHoldSettings", { token: staff });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toEqual({ result: { holdStockMinutes: 60, revision: 0 } });

  const saved = await op("tancommerceSaveStockHoldSettings", {
    token: staff,
    method: "POST",
    input: { holdStockMinutes: 12, expectedRevision: 0 },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { holdStockMinutes: 12, revision: 1 } });

  const record = await (
    await getStorage()
  ).getDocument(storeSettingsCollection.name, STORE_STOCK_HOLD_SETTING_ID);
  expect(record?.doc).toMatchObject({
    key: STORE_STOCK_HOLD_SETTING_KEY,
    valueJson: JSON.stringify({ holdStockMinutes: 12 }),
    published: false,
  });

  const stale = await op("tancommerceSaveStockHoldSettings", {
    token: staff,
    method: "POST",
    input: { holdStockMinutes: 20, expectedRevision: 0 },
  });
  expect(stale.status).toBe(409);
  expect(await (await op("tancommerceGetStockHoldSettings", { token: staff })).json()).toEqual({
    result: { holdStockMinutes: 12, revision: 1 },
  });
});

it("denies non-staff access and rejects disabled, non-integer, and malformed hold policies", async () => {
  expect((await op("tancommerceGetStockHoldSettings")).status).toBe(403);
  expect((await op("tancommerceGetStockHoldSettings", { token: viewer })).status).toBe(403);

  for (const holdStockMinutes of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 1_000_000_000_000]) {
    const response = await op("tancommerceSaveStockHoldSettings", {
      token: staff,
      method: "POST",
      input: { holdStockMinutes, expectedRevision: 0 },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  }

  const denied = await op("tancommerceSaveStockHoldSettings", {
    token: viewer,
    method: "POST",
    input: { holdStockMinutes: 10, expectedRevision: 0 },
  });
  expect(denied.status).toBe(403);
});

it("refuses policy writes when atomic collection locks are unavailable", async () => {
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  const transaction = vi.spyOn(storage, "transaction");
  try {
    for (const transactionMode of ["batch", "composite"] as const) {
      Object.defineProperty(storage, "transactionMode", {
        configurable: true,
        value: transactionMode,
      });
      const response = await op("tancommerceSaveStockHoldSettings", {
        token: staff,
        method: "POST",
        input: { holdStockMinutes: 10, expectedRevision: 0 },
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
      expect(transaction).not.toHaveBeenCalled();
    }
  } finally {
    transaction.mockRestore();
    if (original) {
      Object.defineProperty(storage, "transactionMode", original);
    } else {
      Reflect.deleteProperty(storage, "transactionMode");
    }
  }
});

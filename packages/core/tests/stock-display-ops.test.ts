import { getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { storeSettingsCollection } from "../src/collections/index.ts";
import {
  STORE_STOCK_DISPLAY_SETTING_ID,
  STORE_STOCK_DISPLAY_SETTING_KEY,
} from "../src/stock-display-schema.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reads and saves private stock display settings with a revision check", async () => {
  const initialResponse = await op("tancommerceGetStockDisplaySettings", { token: staff });
  expect(initialResponse.status).toBe(200);
  expect(await initialResponse.json()).toEqual({
    result: {
      hideOutOfStock: false,
      stockDisplayFormat: "always",
      lowStockThreshold: 2,
      revision: 0,
    },
  });

  const saveResponse = await op("tancommerceSaveStockDisplaySettings", {
    token: staff,
    method: "POST",
    input: {
      hideOutOfStock: true,
      stockDisplayFormat: "low_amount",
      lowStockThreshold: 4,
      expectedRevision: 0,
    },
  });
  expect(saveResponse.status, await saveResponse.clone().text()).toBe(200);
  expect(await saveResponse.json()).toEqual({
    result: {
      hideOutOfStock: true,
      stockDisplayFormat: "low_amount",
      lowStockThreshold: 4,
      revision: 1,
    },
  });

  const record = await (
    await getStorage()
  ).getDocument(storeSettingsCollection.name, STORE_STOCK_DISPLAY_SETTING_ID);
  expect(record?.doc).toMatchObject({
    key: STORE_STOCK_DISPLAY_SETTING_KEY,
    valueJson: JSON.stringify({
      hideOutOfStock: true,
      stockDisplayFormat: "low_amount",
      lowStockThreshold: 4,
    }),
    published: false,
  });

  const staleResponse = await op("tancommerceSaveStockDisplaySettings", {
    token: staff,
    method: "POST",
    input: {
      hideOutOfStock: false,
      stockDisplayFormat: "no_amount",
      lowStockThreshold: 0,
      expectedRevision: 0,
    },
  });
  expect(staleResponse.status).toBe(409);
  expect(await (await op("tancommerceGetStockDisplaySettings", { token: staff })).json()).toEqual({
    result: {
      hideOutOfStock: true,
      stockDisplayFormat: "low_amount",
      lowStockThreshold: 4,
      revision: 1,
    },
  });
});

it("denies anonymous and read-only sessions and rejects malformed settings", async () => {
  expect((await op("tancommerceGetStockDisplaySettings")).status).toBe(403);
  expect((await op("tancommerceGetStockDisplaySettings", { token: viewer })).status).toBe(403);
  expect(
    (
      await op("tancommerceSaveStockDisplaySettings", {
        token: viewer,
        method: "POST",
        input: {
          hideOutOfStock: false,
          stockDisplayFormat: "always",
          lowStockThreshold: 2,
          expectedRevision: 0,
        },
      })
    ).status,
  ).toBe(403);

  for (const invalid of [
    { hideOutOfStock: false, stockDisplayFormat: "unknown", lowStockThreshold: 2 },
    { hideOutOfStock: false, stockDisplayFormat: "always", lowStockThreshold: -1 },
  ]) {
    const response = await op("tancommerceSaveStockDisplaySettings", {
      token: staff,
      method: "POST",
      input: { ...invalid, expectedRevision: 0 },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  }
});

it("refuses settings writes when storage cannot provide atomic collection locks", async () => {
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  const transaction = vi.spyOn(storage, "transaction");
  try {
    for (const transactionMode of ["batch", "composite"] as const) {
      Object.defineProperty(storage, "transactionMode", {
        configurable: true,
        value: transactionMode,
      });
      const response = await op("tancommerceSaveStockDisplaySettings", {
        token: staff,
        method: "POST",
        input: {
          hideOutOfStock: true,
          stockDisplayFormat: "no_amount",
          lowStockThreshold: 2,
          expectedRevision: 0,
        },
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

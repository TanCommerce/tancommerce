import { commitDocument } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { expect, it } from "vite-plus/test";
import {
  loadStoreWeightUnit,
  STORE_WEIGHT_UNIT_SETTING_ID,
  storeWeightUnitFromRecord,
} from "../src/shipping-weight.ts";
import "./checkout-fixture.ts";

it("defaults legacy stores to pounds and reads the supported private store setting", async () => {
  expect(await loadStoreWeightUnit()).toBe("lbs");

  for (const unit of ["kg", "g", "lbs", "oz"] as const) {
    await commitDocument("store_settings", STORE_WEIGHT_UNIT_SETTING_ID, {
      key: "weight_unit",
      valueJson: unit,
      published: false,
    });
    expect(await loadStoreWeightUnit()).toBe(unit);
  }
  await expect(
    commitDocument("store_settings", STORE_WEIGHT_UNIT_SETTING_ID, {
      key: "weight_unit",
      valueJson: "ton",
      published: false,
    }),
  ).rejects.toThrow();
});

it("rejects malformed saved weight units and storage failures", async () => {
  expect(() =>
    storeWeightUnitFromRecord({
      doc: { key: "weight_unit", valueJson: "ton" },
      deletedAt: null,
    }),
  ).toThrow();

  const unavailableStorage: Pick<StorageOps, "getDocument"> = {
    async getDocument() {
      throw new Error("storage is unavailable");
    },
  };
  await expect(loadStoreWeightUnit(unavailableStorage)).rejects.toMatchObject({
    code: "INTERNAL",
    details: { reason: "STORE_WEIGHT_UNIT_UNAVAILABLE" },
  });
});

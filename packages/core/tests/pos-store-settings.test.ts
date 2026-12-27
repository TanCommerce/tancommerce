import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { op, staff, viewer } from "./checkout-fixture.ts";

const settings = {
  name: "Clay Shop",
  address: { line1: "1 Main Street", city: "New York", country: "US" },
  contact: { email: "store@example.test", phone: "+1 212 555 0100" },
  receiptPolicy: { email: true, print: false },
};

const save = (token: string, value = settings, expectedVersion = "0") =>
  op("tancommerceSavePosStoreSettings", {
    token,
    method: "POST",
    input: { settings: value, expectedVersion },
  });

it("saves private physical store settings with optimistic revision checks", async () => {
  expect(await (await op("tancommerceGetPosStoreSettings", { token: staff })).json()).toEqual({
    result: { settings: null, version: "0" },
  });
  const saved = await save(staff);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ result: { settings, version: "1" } });
  expect((await save(staff)).status).toBe(409);
  expect(await (await op("tancommerceGetStoreProfile")).json()).toEqual({
    result: { name: "TanCommerce" },
  });
  const record = await (await getStorage()).getDocument("store_settings", "pos-store-settings");
  expect(record?.doc).toMatchObject({ key: "pos_store_settings", published: false });
});

it("denies nonstaff and rejects invalid addresses and receipt policy", async () => {
  expect((await op("tancommerceGetPosStoreSettings")).status).toBe(403);
  expect((await op("tancommerceGetPosStoreSettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer)).status).toBe(403);
  expect(
    (await save(staff, { ...settings, address: { ...settings.address, country: "ZZ" } })).status,
  ).toBe(400);
  expect((await save(staff, { ...settings, name: "Bad\nname" })).status).toBe(400);
  const response = await op("tancommerceSavePosStoreSettings", {
    token: staff,
    method: "POST",
    input: { settings: { ...settings, receiptPolicy: { email: true } }, expectedVersion: "0" },
  });
  expect(response.status).toBe(400);
});

import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("saves the public store name with a revision and keeps settings private", async () => {
  expect(await (await op("tancommerceGetStoreProfile")).json()).toEqual({
    result: { name: "TanCommerce" },
  });
  expect(await (await op("tancommerceGetStoreProfileSettings", { token: staff })).json()).toEqual({
    result: { name: "TanCommerce", version: "0" },
  });
  const saved = await op("tancommerceSaveStoreProfileSettings", {
    token: staff,
    method: "POST",
    input: { name: "  Clay Shop  ", expectedVersion: "0" },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { name: "Clay Shop", version: "1" } });
  expect(await (await op("tancommerceGetStoreProfile")).json()).toEqual({
    result: { name: "Clay Shop" },
  });
  const record = await (await getStorage()).getDocument("store_settings", "store-profile");
  expect(record?.doc).toMatchObject({ key: "store_profile", published: false });
  const stale = await op("tancommerceSaveStoreProfileSettings", {
    token: staff,
    method: "POST",
    input: { name: "Other", expectedVersion: "0" },
  });
  expect(stale.status).toBe(409);
});

it("denies nonstaff changes and rejects invalid public names", async () => {
  expect((await op("tancommerceGetStoreProfileSettings")).status).toBe(403);
  expect((await op("tancommerceGetStoreProfileSettings", { token: viewer })).status).toBe(403);
  const denied = await op("tancommerceSaveStoreProfileSettings", {
    token: viewer,
    method: "POST",
    input: { name: "Other", expectedVersion: "1" },
  });
  expect(denied.status).toBe(403);
  for (const name of ["", "a".repeat(121), "bad\nname"]) {
    const response = await op("tancommerceSaveStoreProfileSettings", {
      token: staff,
      method: "POST",
      input: { name, expectedVersion: "1" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  }
});

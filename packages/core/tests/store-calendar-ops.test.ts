import type { CmsOpContext } from "@tanstack/cms-core";
import { publicContext } from "@tanstack/cms-core/server";
import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { storeSettingsCollection } from "../src/collections/index.ts";
import { loadStoreWeekStartsOn } from "../src/store-calendar.ts";
import { storeCalendarOps } from "../src/store-calendar-ops.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reads the Monday default and atomically saves a private week-start setting", async () => {
  const initial = await op("tancommerceGetStoreCalendarSettings", { token: staff });
  expect(initial.status, await initial.clone().text()).toBe(200);
  expect(await initial.json()).toEqual({ result: { weekStartsOn: 1, version: "0" } });

  const saved = await op("tancommerceSaveStoreCalendarSettings", {
    token: staff,
    method: "POST",
    input: { weekStartsOn: 6, expectedVersion: "0" },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { weekStartsOn: 6, version: "1" } });

  const storage = await getStorage();
  const record = await storage.getDocument(storeSettingsCollection.name, "week-start");
  expect(record?.doc).toMatchObject({ key: "week_start", valueJson: "6", published: false });
  await expect(loadStoreWeekStartsOn(storage)).resolves.toBe(6);

  const stale = await op("tancommerceSaveStoreCalendarSettings", {
    token: staff,
    method: "POST",
    input: { weekStartsOn: 0, expectedVersion: "0" },
  });
  expect(stale.status).toBe(409);
  expect(await (await op("tancommerceGetStoreCalendarSettings", { token: staff })).json()).toEqual({
    result: { weekStartsOn: 6, version: "1" },
  });
});

it("denies non-staff access and rejects invalid calendar inputs", async () => {
  expect((await op("tancommerceGetStoreCalendarSettings")).status).toBe(403);
  expect((await op("tancommerceGetStoreCalendarSettings", { token: viewer })).status).toBe(403);

  for (const weekStartsOn of [-1, 1.5, 7, "0", null]) {
    const response = await op("tancommerceSaveStoreCalendarSettings", {
      token: staff,
      method: "POST",
      input: { weekStartsOn, expectedVersion: "0" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  }

  const denied = await op("tancommerceSaveStoreCalendarSettings", {
    token: viewer,
    method: "POST",
    input: { weekStartsOn: 0, expectedVersion: "0" },
  });
  expect(denied.status).toBe(403);
  expect(
    await (await getStorage()).getDocument(storeSettingsCollection.name, "week-start"),
  ).toBeNull();

  const [getSettings] = storeCalendarOps();
  const baseContext: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "calendar-admin" },
      permissions: ["content.read"],
    },
  };
  const rejectedContexts: Array<CmsOpContext> = [
    { ...baseContext, actor: "agent" },
    { ...baseContext, session: { ...baseContext.session, agent: "cms-agent" } },
    { ...baseContext, session: { ...baseContext.session, scope: { apiKeyId: "cms-key" } } },
    {
      ...baseContext,
      session: { ...baseContext.session, scope: { collections: [storeSettingsCollection.name] } },
    },
  ];
  for (const context of rejectedContexts) {
    await expect(getSettings.run({}, context)).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});

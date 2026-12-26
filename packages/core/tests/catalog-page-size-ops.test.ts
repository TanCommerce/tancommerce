import type { CmsOpContext } from "@tanstack/cms-core";
import { publicContext } from "@tanstack/cms-core/server";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { storeSettingsCollection } from "../src/collections/index.ts";
import { loadStoreCatalogPageSize } from "../src/catalog-page-size.ts";
import { storeCatalogPageSizeOps } from "../src/catalog-page-size-ops.ts";
import { browseCatalog } from "../src/catalog.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reads the default page size and atomically saves a private catalog-page-size setting", async () => {
  const initial = await op("tancommerceGetStoreCatalogSettings", { token: staff });
  expect(initial.status, await initial.clone().text()).toBe(200);
  expect(await initial.json()).toEqual({ result: { pageSize: 12, version: "0" } });

  const saved = await op("tancommerceSaveStoreCatalogSettings", {
    token: staff,
    method: "POST",
    input: { pageSize: 24, expectedVersion: "0" },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { pageSize: 24, version: "1" } });

  const storage = await getStorage();
  const record = await storage.getDocument(storeSettingsCollection.name, "catalog-page-size");
  expect(record?.doc).toMatchObject({
    key: "catalog_page_size",
    valueJson: "24",
    published: false,
  });
  await expect(loadStoreCatalogPageSize(storage)).resolves.toBe(24);

  const stale = await op("tancommerceSaveStoreCatalogSettings", {
    token: staff,
    method: "POST",
    input: { pageSize: 1, expectedVersion: "0" },
  });
  expect(stale.status).toBe(409);
  expect(await (await op("tancommerceGetStoreCatalogSettings", { token: staff })).json()).toEqual({
    result: { pageSize: 24, version: "1" },
  });
});

it("applies the saved default after filtering while preserving explicit query sizes", async () => {
  for (const id of ["unique-cup-a", "unique-cup-b", "plate"]) {
    await commitDocument("product", id, { title: id, published: true });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 5,
      published: true,
    });
  }
  const saved = await op("tancommerceSaveStoreCatalogSettings", {
    token: staff,
    method: "POST",
    input: { pageSize: 1, expectedVersion: "0" },
  });
  expect(saved.status).toBe(200);
  const page = await browseCatalog({ page: 2, search: "unique-cup", order: "menu-order" });
  expect(page).toMatchObject({ total: 2, pageSize: 1, pageCount: 2 });
  expect(page.items.map(({ id }) => id)).toEqual(["unique-cup-b"]);
  const explicit = await browseCatalog({ page: 1, pageSize: 3, search: "unique-cup" });
  expect(explicit).toMatchObject({ total: 2, pageSize: 3, pageCount: 1 });
});

it("denies non-staff access and rejects invalid catalog inputs", async () => {
  expect((await op("tancommerceGetStoreCatalogSettings")).status).toBe(403);
  expect((await op("tancommerceGetStoreCatalogSettings", { token: viewer })).status).toBe(403);

  for (const pageSize of [-1, 0, 1.5, 101, "12", null]) {
    const response = await op("tancommerceSaveStoreCatalogSettings", {
      token: staff,
      method: "POST",
      input: { pageSize, expectedVersion: "0" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  }

  const denied = await op("tancommerceSaveStoreCatalogSettings", {
    token: viewer,
    method: "POST",
    input: { pageSize: 1, expectedVersion: "0" },
  });
  expect(denied.status).toBe(403);
  expect(
    await (await getStorage()).getDocument(storeSettingsCollection.name, "catalog-page-size"),
  ).toBeNull();

  const [getSettings] = storeCatalogPageSizeOps();
  const baseContext: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "catalog-admin" },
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

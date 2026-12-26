import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { context, op, staff, viewer } from "./checkout-fixture.ts";
import { evaluateStoreVisibility } from "../src/store-visibility.ts";

function save(policy: object, expectedVersion = "0", token = staff) {
  return op("tancommerceSaveStoreVisibilitySettings", {
    token,
    method: "POST",
    input: { policy, expectedVersion },
  });
}

it("enforces scoped visibility and requires trusted preview authorization", async () => {
  const authorizePreview = vi.fn(async () => false);
  expect(await evaluateStoreVisibility({ target: "commerce", authorizePreview })).toEqual({
    allowed: true,
    cacheControl: null,
  });
  expect(authorizePreview).not.toHaveBeenCalled();
  expect((await save({ mode: "coming_soon", scope: "commerce" })).status).toBe(200);
  expect(await evaluateStoreVisibility({ target: "site", authorizePreview })).toEqual({
    allowed: true,
    cacheControl: null,
  });
  expect(await evaluateStoreVisibility({ target: "commerce", authorizePreview })).toEqual({
    allowed: false,
    status: 503,
    cacheControl: "private, no-store",
  });
  expect(
    await evaluateStoreVisibility({ target: "commerce", authorizePreview: () => true }),
  ).toEqual({ allowed: true, cacheControl: "private, no-store" });
  expect(
    await evaluateStoreVisibility({
      target: "commerce",
      authorizePreview: () => {
        throw new Error("identity unavailable");
      },
    }),
  ).toMatchObject({ allowed: false });
  expect((await save({ mode: "private", scope: "site" }, "1")).status).toBe(200);
  expect(await evaluateStoreVisibility({ target: "site", authorizePreview })).toMatchObject({
    allowed: false,
    status: 403,
  });
}, 30_000);

it("rejects unauthorized, invalid and stale settings and fails closed on corrupt storage", async () => {
  expect((await save({ mode: "private", scope: "site" }, "0", viewer)).status).toBe(403);
  expect((await save({ mode: "public", scope: "invalid" })).status).toBeGreaterThanOrEqual(400);
  expect((await save({ mode: "private", scope: "site" })).status).toBe(200);
  expect((await save({ mode: "public", scope: "site" })).status).toBe(409);
  await commitDocument(
    "store_settings",
    "store-visibility",
    {
      key: "store_visibility",
      valueJson: "{}",
      published: false,
    },
    { ctx: context },
  );
  await expect(
    evaluateStoreVisibility({ target: "commerce", authorizePreview: () => true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
}, 30_000);

import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import { confirmShopper, op, owner, setItem, staff, viewer } from "./checkout-fixture.ts";

const get = (token = staff) => op("tancommerceGetCouponSetupBlueprint", { token });
const restore = (input: object, token = staff) =>
  op("tancommerceImportCouponSetupBlueprint", { token, method: "POST", input });

it("exports only supported policy and restores it atomically with revision checks", async () => {
  const initial = await get();
  expect(initial.status).toBe(200);
  const { result } = z
    .object({
      result: z.object({
        blueprint: z.object({
          schemaVersion: z.literal(1),
          couponEnabled: z.boolean(),
          couponCalculation: z.enum(["independent", "sequential"]),
        }),
        versions: z.object({ enabled: z.int(), calculation: z.int() }),
      }),
    })
    .parse(await initial.json());
  expect(result).toEqual({
    blueprint: { schemaVersion: 1, couponEnabled: true, couponCalculation: "independent" },
    versions: { enabled: 0, calculation: 0 },
  });
  const blueprint = { schemaVersion: 1, couponEnabled: false, couponCalculation: "sequential" };
  const saved = await restore({ blueprint, expectedVersions: result.versions });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({
    result: { blueprint, versions: { enabled: 1, calculation: 1 } },
  });
  const stale = await restore({ blueprint: result.blueprint, expectedVersions: result.versions });
  expect(stale.status).toBe(409);
  expect(await (await get()).json()).toEqual({
    result: { blueprint, versions: { enabled: 1, calculation: 1 } },
  });
  const storage = await getStorage();
  expect((await storage.getDocument("store_settings", "coupon-enabled"))?.doc).toMatchObject({
    valueJson: "no",
    published: false,
  });
  expect((await storage.getDocument("store_settings", "coupon-calculation"))?.doc).toMatchObject({
    valueJson: "sequential",
    published: false,
  });
  await commitDocument("coupon", "blueprint-test", {
    code: "BLUEPRINT",
    status: "active",
    discountType: "percent",
    amount: 1000,
    published: false,
  });
  await setItem(owner, "sand", 1);
  const rejected = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "BLUEPRINT" },
  });
  expect(rejected.status).toBe(409);
  await expect(confirmShopper(owner)).resolves.toBeDefined();
  const restored = await restore({
    blueprint: result.blueprint,
    expectedVersions: { enabled: 1, calculation: 1 },
  });
  expect(restored.status).toBe(200);
  const applied = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "BLUEPRINT" },
  });
  expect(applied.status, await applied.clone().text()).toBe(200);
});

it("rejects unauthorized, unknown and secret-bearing blueprints", async () => {
  const input = {
    blueprint: { schemaVersion: 1, couponEnabled: false, couponCalculation: "sequential" },
    expectedVersions: { enabled: 0, calculation: 0 },
  };
  expect((await get(viewer)).status).toBe(403);
  expect((await restore(input, viewer)).status).toBe(403);
  expect((await restore({ ...input, secret: "never-store" })).status).toBe(400);
  expect(
    (await restore({ ...input, blueprint: { ...input.blueprint, schemaVersion: 2 } })).status,
  ).toBe(400);
  const storage = await getStorage();
  expect(await storage.getDocument("store_settings", "coupon-enabled")).toBeNull();
  expect(await storage.getDocument("store_settings", "coupon-calculation")).toBeNull();
});

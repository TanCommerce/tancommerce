import { expect, it } from "vite-plus/test";
import { loadStoreWeightUnit } from "../src/shipping-weight.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const save = (token: string, unit: string, expectedVersion = "0") =>
  op("tancommerceSaveWeightUnitSettings", {
    token,
    method: "POST",
    input: { unit, expectedVersion },
  });

it("lets staff change the store weight unit with revision and permission checks", async () => {
  expect(await loadStoreWeightUnit()).toBe("lbs");
  expect((await op("tancommerceGetWeightUnitSettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer, "kg")).status).toBe(403);
  expect((await save(staff, "stone")).status).toBe(400);
  expect((await save(staff, "kg")).status).toBe(200);
  expect(await loadStoreWeightUnit()).toBe("kg");
  expect((await save(staff, "g")).status).toBe(409);
});

import { expect, it } from "vite-plus/test";
import { cartNavigationSettings } from "../src/cart-navigation.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const save = (token: string, redirectAfterAdd: boolean, expectedVersion: string) =>
  op("tancommerceSaveCartNavigationSettings", {
    token,
    method: "POST",
    input: { redirectAfterAdd, expectedVersion },
  });

it("restricts cart navigation writes and exposes only the public preference", async () => {
  const initial = await op("tancommerceGetCartNavigation");
  expect(await initial.json()).toMatchObject({ result: { redirectAfterAdd: false } });
  expect((await op("tancommerceGetCartNavigationSettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer, true, "0")).status).toBe(403);
  expect((await save(staff, true, "0")).status).toBe(200);
  expect((await save(staff, false, "0")).status).toBe(409);
  expect(await (await op("tancommerceGetCartNavigation")).json()).toEqual({
    result: { redirectAfterAdd: true },
  });
  expect((await save(staff, false, "1")).status).toBe(200);
  expect(() =>
    cartNavigationSettings({
      doc: { key: "cart_redirect_after_add", valueJson: "true", published: false, _revision: 1 },
      deletedAt: null,
    }),
  ).toThrow();
});

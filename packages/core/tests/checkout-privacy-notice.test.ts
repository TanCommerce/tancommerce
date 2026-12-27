import { getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { checkoutPrivacyNoticeFromRecord } from "../src/checkout-privacy-notice.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const save = (token: string, notice: string, expectedVersion = "0") =>
  op("tancommerceSaveCheckoutPrivacyNoticeSettings", {
    token,
    method: "POST",
    input: { notice, expectedVersion },
  });

const read = () => op("tancommerceGetCheckoutPrivacyNotice");

it("publishes only the notice and restricts revision-checked changes to staff", async () => {
  expect(await (await read()).json()).toMatchObject({ result: { notice: "" } });
  expect((await op("tancommerceGetCheckoutPrivacyNoticeSettings", { token: viewer })).status).toBe(
    403,
  );
  expect((await save(viewer, "Private")).status).toBe(403);
  expect((await save(staff, "x".repeat(2001))).status).toBe(400);
  expect((await save(staff, "bad\u0000notice")).status).toBe(400);
  expect((await save(staff, "We use your data to fulfill your order.")).status).toBe(200);
  expect((await save(staff, "Stale")).status).toBe(409);
  expect(await (await read()).json()).toMatchObject({
    result: { notice: "We use your data to fulfill your order." },
  });
  expect(
    await getAs(publicContext(), {
      collection: "store_settings",
      id: "checkout-privacy-notice",
    }).catch(() => null),
  ).toBeNull();
  expect((await save(staff, "", "1")).status).toBe(200);
  expect(await (await read()).json()).toMatchObject({ result: { notice: "" } });
});

it("rejects corrupt or published settings", () => {
  for (const doc of [
    { key: "checkout_privacy_notice", valueJson: "notice", published: true, _revision: 1 },
    { key: "other", valueJson: "notice", published: false, _revision: 1 },
    { key: "checkout_privacy_notice", valueJson: 42, published: false, _revision: 1 },
  ]) {
    expect(() => checkoutPrivacyNoticeFromRecord({ doc, deletedAt: null })).toThrow();
  }
});

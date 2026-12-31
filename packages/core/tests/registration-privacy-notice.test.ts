import { getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { registrationPrivacyNoticeFromRecord } from "../src/registration-privacy-notice.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const save = (token: string, notice: string, expectedVersion = "0") =>
  op("tancommerceSaveRegistrationPrivacyNoticeSettings", {
    token,
    method: "POST",
    input: { notice, expectedVersion },
  });

const read = () => op("tancommerceGetRegistrationPrivacyNotice");

it("publishes only the notice and restricts revision-checked changes to staff", async () => {
  expect(await (await read()).json()).toMatchObject({ result: { notice: "" } });
  expect(
    (await op("tancommerceGetRegistrationPrivacyNoticeSettings", { token: viewer })).status,
  ).toBe(403);
  expect((await save(viewer, "Private")).status).toBe(403);
  expect((await save(staff, "x".repeat(2001))).status).toBe(400);
  expect((await save(staff, "bad\u0000notice")).status).toBe(400);
  expect((await save(staff, "We use your data to manage your account.")).status).toBe(200);
  expect((await save(staff, "Stale")).status).toBe(409);
  expect(await (await read()).json()).toMatchObject({
    result: { notice: "We use your data to manage your account." },
  });
  expect(
    await getAs(publicContext(), {
      collection: "store_settings",
      id: "registration-privacy-notice",
    }).catch(() => null),
  ).toBeNull();
  expect((await save(staff, "", "1")).status).toBe(200);
  expect(await (await read()).json()).toMatchObject({ result: { notice: "" } });
});

it("rejects corrupt or published settings", () => {
  for (const doc of [
    { key: "registration_privacy_notice", valueJson: "notice", published: true, _revision: 1 },
    { key: "other", valueJson: "notice", published: false, _revision: 1 },
    { key: "registration_privacy_notice", valueJson: 42, published: false, _revision: 1 },
  ]) {
    expect(() => registrationPrivacyNoticeFromRecord({ doc, deletedAt: null })).toThrow();
  }
});

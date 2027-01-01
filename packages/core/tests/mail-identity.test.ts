import { commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { withStoreMailIdentity } from "../src/mail.ts";
import { loadMailIdentity, readMailIdentity } from "../src/mail-identity.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const identity = { name: "Store", from: "store@example.test", replyTo: "support@example.test" };
const notifications = {
  customerOrderConfirmation: true,
  customerOrderCompleted: true,
  customerOrderNote: true,
  customerOrderRefund: true,
};
const save = (token: string, value: object, expectedVersion = "0") =>
  op("tancommerceSaveMailIdentitySettings", {
    token,
    method: "POST",
    input: { identity: value, notifications, expectedVersion },
  });

it("restricts sender settings to staff and rejects unsafe, stale and private reads", async () => {
  expect(await loadMailIdentity()).toEqual({
    identity: { name: "", from: "", replyTo: "" },
    notifications,
  });
  expect(
    readMailIdentity({
      doc: {
        key: "mail_identity",
        published: false,
        valueJson: JSON.stringify(identity),
        _revision: 1,
      },
      deletedAt: null,
    }),
  ).toEqual({ identity, notifications, version: "1" });
  expect((await op("tancommerceGetMailIdentitySettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer, identity)).status).toBe(403);
  for (const invalid of [
    { ...identity, name: "Store\r\nBcc: victim@example.test" },
    { ...identity, from: "store@example.test\r\nBcc: victim@example.test" },
    { ...identity, from: "" },
    { ...identity, replyTo: "invalid" },
  ]) {
    expect((await save(staff, invalid)).status).toBe(400);
  }
  expect((await save(staff, identity)).status).toBe(200);
  expect(await loadMailIdentity()).toEqual({ identity, notifications });
  expect((await save(staff, identity)).status).toBe(409);
  expect(
    await getAs(publicContext(), { collection: "store_settings", id: "mail-identity" }).catch(
      () => null,
    ),
  ).toBeNull();
  expect(() =>
    readMailIdentity({
      doc: { key: "mail_identity", published: true, valueJson: identity, _revision: 1 },
      deletedAt: null,
    }),
  ).toThrow();
});

it("applies the current identity to host delivery without changing explicit message fields", async () => {
  const send = vi.fn(async () => ({ id: "message-1" }));
  const adapter = withStoreMailIdentity({ send });
  const message = {
    to: "shopper@example.test",
    subject: "Order",
    text: "Hello",
    idempotencyKey: "order-1",
  };
  await adapter.send(message);
  expect(send).toHaveBeenLastCalledWith(message);
  expect((await save(staff, identity)).status).toBe(200);
  await adapter.send(message);
  expect(send).toHaveBeenLastCalledWith({
    ...message,
    from: '"Store" <store@example.test>',
    replyTo: "support@example.test",
  });
  await adapter.send({ ...message, from: "other@example.test", replyTo: "other@example.test" });
  expect(send).toHaveBeenLastCalledWith({
    ...message,
    from: "other@example.test",
    replyTo: "other@example.test",
  });
  await commitDocument("store_settings", "mail-identity", {
    key: "mail_identity",
    valueJson: JSON.stringify({ ...identity, from: "bad" }),
    published: false,
  });
  await expect(adapter.send(message)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(3);
});

it("preserves notification choices when an older client updates sender identity", async () => {
  const disabled = {
    customerOrderConfirmation: false,
    customerOrderCompleted: false,
    customerOrderNote: false,
    customerOrderRefund: false,
  };
  const first = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: { identity, notifications: disabled, expectedVersion: "0" },
  });
  expect(first.status, await first.clone().text()).toBe(200);
  const legacySave = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: {
      identity: { name: "Updated store", from: "store@example.test", replyTo: "" },
      expectedVersion: "1",
    },
  });
  expect(legacySave.status, await legacySave.clone().text()).toBe(200);
  expect(await loadMailIdentity()).toEqual({
    identity: { name: "Updated store", from: "store@example.test", replyTo: "" },
    notifications: disabled,
  });
});

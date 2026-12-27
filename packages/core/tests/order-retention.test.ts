import { expect, it } from "vite-plus/test";
import {
  defaultOrderRetentionPolicy,
  orderRetentionFromRecord,
  planOrderRetention,
} from "../src/order-retention.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const policy = {
  ...defaultOrderRetentionPolicy,
  pending: { amount: 1, unit: "days" as const },
  failed: { amount: 2, unit: "weeks" as const },
  cancelled: { amount: 1, unit: "months" as const },
  refunded: { amount: 1, unit: "years" as const },
  fulfilled: { amount: 1, unit: "months" as const },
  removePersonalDataOnRequest: true,
};

const read = (token: string) => op("tancommerceGetOrderRetentionSettings", { token });
const save = (token: string, value: unknown, expectedVersion = "0") =>
  op("tancommerceSaveOrderRetentionSettings", {
    token,
    method: "POST",
    input: { policy: value, expectedVersion },
  });

it("restricts policy changes to staff and rejects invalid or stale writes", async () => {
  expect((await read(viewer)).status).toBe(403);
  expect((await save(viewer, policy)).status).toBe(403);
  expect((await save(staff, { ...policy, pending: { amount: 0, unit: "days" } })).status).toBe(400);
  expect((await save(staff, policy)).status).toBe(200);
  expect((await save(staff, policy)).status).toBe(409);
  expect(await (await read(staff)).json()).toMatchObject({ result: { policy, version: "1" } });
});

it("plans only eligible records and preserves active, held and unconfigured orders", () => {
  const at = Date.parse("2026-01-31T12:00:00Z");
  const now = Date.parse("2026-02-28T12:00:00Z");
  const input = {
    policy,
    status: "fulfilled" as const,
    paymentStatus: "paid" as const,
    statusChangedAt: at,
    now,
    onHold: false,
  };
  expect(planOrderRetention(input)).toEqual({ action: "anonymize", eligibleAt: now });
  expect(planOrderRetention({ ...input, now: now - 1 })).toEqual({
    action: "retain",
    eligibleAt: now,
  });
  expect(planOrderRetention({ ...input, onHold: true })).toEqual({ action: "retain" });
  expect(planOrderRetention({ ...input, status: "processing" })).toEqual({ action: "retain" });
  expect(
    planOrderRetention({ ...input, status: "fulfilled", paymentStatus: "partially_refunded" }),
  ).toEqual({ action: "retain" });
  expect(planOrderRetention({ ...input, policy: defaultOrderRetentionPolicy })).toEqual({
    action: "retain",
  });
  expect(planOrderRetention({ ...input, statusChangedAt: Number.NaN })).toEqual({
    action: "retain",
  });
  expect(planOrderRetention({ ...input, status: "pending", paymentStatus: "failed" }).action).toBe(
    "trash",
  );
  expect(
    planOrderRetention({ ...input, status: "refunded", paymentStatus: "refunded" }).action,
  ).toBe("retain");
});

it("rejects corrupt and public retention settings", () => {
  expect(() =>
    orderRetentionFromRecord({
      doc: {
        key: "order_retention_policy",
        valueJson: policy,
        published: true,
        _revision: 1,
      },
      deletedAt: null,
    }),
  ).toThrow();
});

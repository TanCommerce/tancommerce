import { expect, it } from "vite-plus/test";
import { op, staff, viewer } from "./checkout-fixture.ts";

const policy = { yearly: [30, 7], multi_month: 14, monthly_or_shorter: 3 };

function save(
  value: unknown,
  expectedVersion = "0",
  token = staff,
  ukCoolingOffEnabled: unknown = false,
) {
  return op("tancommerceSaveStripeSubscriptionReminderSettings", {
    token,
    method: "POST",
    input: { policy: value, expectedVersion, ukCoolingOffEnabled },
  });
}

it("allows staff to read and revision-save the private Stripe reminder policy", async () => {
  const initial = await op("tancommerceGetStripeSubscriptionReminderSettings", { token: staff });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    result: { policy: {}, ukCoolingOffEnabled: false, version: "0" },
  });

  const saved = await save(policy, "0", staff, true);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    result: {
      policy: { yearly: [30, 7], multi_month: [14], monthly_or_shorter: [3] },
      ukCoolingOffEnabled: true,
      version: "1",
    },
  });

  const stale = await save({}, "0");
  expect(stale.status).toBe(409);
  expect(
    (await op("tancommerceGetStripeSubscriptionReminderSettings", { token: staff })).status,
  ).toBe(200);
});

it("rejects unauthorized and invalid policy changes", async () => {
  expect(
    (await op("tancommerceGetStripeSubscriptionReminderSettings", { token: viewer })).status,
  ).toBe(403);
  expect((await save(policy, "0", viewer)).status).toBe(403);
  expect((await save({ monthly_or_shorter: [30, 7] })).status).toBeGreaterThanOrEqual(400);
  expect((await save({ yearly: [7, 30] })).status).toBeGreaterThanOrEqual(400);
  expect((await save(policy, "0", staff, "yes")).status).toBeGreaterThanOrEqual(400);
});

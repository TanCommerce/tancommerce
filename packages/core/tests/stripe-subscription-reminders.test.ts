import { expect, it } from "vite-plus/test";
import {
  stripeSubscriptionReminderGroup,
  stripeSubscriptionReminderSchedule,
} from "../src/stripe-subscription-reminders.ts";

it("groups recurring prices by interval without guessing malformed plans", () => {
  expect(stripeSubscriptionReminderGroup({ interval: "year", intervalCount: 2 })).toBe("yearly");
  expect(stripeSubscriptionReminderGroup({ interval: "month", intervalCount: 3 })).toBe(
    "multi_month",
  );
  expect(stripeSubscriptionReminderGroup({ interval: "week", intervalCount: 1 })).toBe(
    "monthly_or_shorter",
  );
  expect(stripeSubscriptionReminderGroup({ interval: "year", intervalCount: 0 })).toBeNull();
});

it("builds stable one or two reminder instants for the current renewal", () => {
  const input = {
    subscriptionId: "sub_reminderfixture",
    recurring: { interval: "year", intervalCount: 1 },
    renewalAt: 1_800_000_000,
    reminderDays: [30, 7],
  };
  const reminders = stripeSubscriptionReminderSchedule(input);
  expect(reminders).toEqual([
    expect.objectContaining({
      leadDays: 30,
      dueAt: (1_800_000_000 - 30 * 86_400) * 1000,
      renewalAt: 1_800_000_000_000,
      sequence: 1,
    }),
    expect.objectContaining({
      leadDays: 7,
      dueAt: (1_800_000_000 - 7 * 86_400) * 1000,
      sequence: 2,
    }),
  ]);
  expect(
    stripeSubscriptionReminderSchedule(input)?.map(({ idempotencyKey }) => idempotencyKey),
  ).toEqual(reminders?.map(({ idempotencyKey }) => idempotencyKey));
  expect(reminders?.[0]?.idempotencyKey).not.toContain("sub_reminderfixture");
});

it("rejects a second reminder for monthly-or-shorter plans and invalid policies", () => {
  const base = {
    subscriptionId: "sub_reminderfixture",
    recurring: { interval: "month", intervalCount: 1 },
    renewalAt: 1_800_000_000,
  };
  expect(stripeSubscriptionReminderSchedule({ ...base, reminderDays: [14, 3] })).toBeNull();
  expect(stripeSubscriptionReminderSchedule({ ...base, reminderDays: [3, 14] })).toBeNull();
  expect(stripeSubscriptionReminderSchedule({ ...base, reminderDays: [14, 14] })).toBeNull();
  expect(stripeSubscriptionReminderSchedule({ ...base, reminderDays: [0] })).toBeNull();
  expect(
    stripeSubscriptionReminderSchedule({
      ...base,
      subscriptionId: "sub_bad/id",
      reminderDays: [14],
    }),
  ).toBeNull();
});

import { createHash } from "node:crypto";
import { z } from "zod";

const recurringInterval = z.enum(["day", "week", "month", "year"]);
const intervalCount = z.number().int().positive();
const leadDays = z.number().int().positive().max(365);
const unixSeconds = z.number().int().positive().max(253_402_300_799);

export type StripeSubscriptionReminderGroup = "yearly" | "multi_month" | "monthly_or_shorter";

export type StripeSubscriptionReminder = {
  idempotencyKey: string;
  leadDays: number;
  dueAt: number;
  renewalAt: number;
  sequence: 1 | 2;
};

/** Group a Stripe recurring Price using the 9.6.0 reminder plan categories. */
export function stripeSubscriptionReminderGroup(input: {
  interval: unknown;
  intervalCount: unknown;
}): StripeSubscriptionReminderGroup | null {
  const interval = recurringInterval.safeParse(input.interval);
  const count = intervalCount.safeParse(input.intervalCount);
  if (!interval.success || !count.success) {
    return null;
  }
  if (interval.data === "year") {
    return "yearly";
  }
  if (interval.data === "month" && count.data > 1) {
    return "multi_month";
  }
  return "monthly_or_shorter";
}

/**
 * Build stable reminders for one upcoming Stripe renewal. The host owns the
 * chosen lead times; core validates plan eligibility and derives delivery keys.
 */
export function stripeSubscriptionReminderSchedule(input: {
  subscriptionId: string;
  recurring: { interval: unknown; intervalCount: unknown };
  renewalAt: unknown;
  reminderDays: unknown;
}) {
  const subscriptionId = z
    .string()
    .regex(/^sub_[A-Za-z0-9]{1,128}$/)
    .safeParse(input.subscriptionId);
  const group = stripeSubscriptionReminderGroup(input.recurring);
  const renewalAt = unixSeconds.safeParse(input.renewalAt);
  const days = z.array(leadDays).min(1).max(2).safeParse(input.reminderDays);
  if (!subscriptionId.success || !group || !renewalAt.success || !days.success) {
    return null;
  }
  if (new Set(days.data).size !== days.data.length) {
    return null;
  }
  const [firstDay, secondDay] = days.data;
  if (
    days.data.length === 2 &&
    firstDay !== undefined &&
    secondDay !== undefined &&
    firstDay <= secondDay
  ) {
    return null;
  }
  if (days.data.length === 2 && group === "monthly_or_shorter") {
    return null;
  }
  return days.data
    .map((daysBefore, index) => {
      const sequence = index === 0 ? 1 : 2;
      const digest = createHash("sha256")
        .update(
          JSON.stringify([
            "stripe-subscription-renewal-reminder-v1",
            subscriptionId.data,
            renewalAt.data,
            sequence,
          ]),
        )
        .digest("hex");
      return {
        idempotencyKey: `tancommerce-subscription-reminder-${digest}`,
        leadDays: daysBefore,
        dueAt: (renewalAt.data - daysBefore * 86_400) * 1000,
        renewalAt: renewalAt.data * 1000,
        sequence,
      } satisfies StripeSubscriptionReminder;
    })
    .sort((left, right) => left.sequence - right.sequence);
}

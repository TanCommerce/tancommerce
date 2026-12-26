import type Stripe from "stripe";

const periodsPerYear = new Map([
  ["day", 365],
  ["week", 52],
  ["month", 12],
  ["year", 1],
]);

export async function readStripeRecurringRevenue(
  stripe: Pick<Stripe, "subscriptions">,
  owns: (subscription: Stripe.Subscription) => Promise<boolean>,
) {
  const totals = new Map<string, { monthlyAmount: number; subscriptions: number }>();
  let unsupported = 0;
  let after: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await stripe.subscriptions.list({
      status: "active",
      limit: 100,
      ...(after === undefined ? null : { starting_after: after }),
    });
    for (const subscription of result.data) {
      if (
        subscription.status !== "active" ||
        subscription.pause_collection ||
        !(await owns(subscription))
      ) {
        continue;
      }
      const item = subscription.items.data[0];
      const price = item?.price;
      const interval = price?.recurring;
      const annualPeriods = interval && periodsPerYear.get(interval.interval);
      if (
        !annualPeriods ||
        !item ||
        !price ||
        !interval ||
        subscription.items.has_more ||
        subscription.items.data.length !== 1 ||
        price.billing_scheme !== "per_unit" ||
        interval.usage_type !== "licensed" ||
        price.transform_quantity ||
        price.unit_amount === null ||
        !Number.isSafeInteger(price.unit_amount) ||
        price.unit_amount < 0 ||
        !item.quantity ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        !Number.isSafeInteger(interval.interval_count) ||
        interval.interval_count < 1 ||
        price.currency !== subscription.currency ||
        !/^[a-z]{3}$/.test(price.currency)
      ) {
        unsupported += 1;
        continue;
      }
      const currency = price.currency.toUpperCase();
      const monthlyAmount =
        price.unit_amount * item.quantity * (annualPeriods / (12 * interval.interval_count));
      const existing = totals.get(currency) ?? { monthlyAmount: 0, subscriptions: 0 };
      existing.monthlyAmount += monthlyAmount;
      existing.subscriptions += 1;
      if (!Number.isSafeInteger(Math.round(existing.monthlyAmount))) {
        throw new Error("Stripe recurring revenue exceeds the supported range.");
      }
      totals.set(currency, existing);
    }
    if (!result.has_more) {
      return {
        unsupported,
        byCurrency: [...totals]
          .toSorted(([left], [right]) => left.localeCompare(right))
          .map(([currency, { monthlyAmount, subscriptions }]) => ({
            currency,
            amount: Math.round(monthlyAmount),
            subscriptions,
          })),
      };
    }
    after = result.data.at(-1)?.id;
    if (!after) {
      break;
    }
  }
  throw new Error("Stripe recurring revenue exceeded the report scan limit.");
}

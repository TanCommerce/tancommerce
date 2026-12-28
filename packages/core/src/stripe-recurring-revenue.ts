import type Stripe from "stripe";

const periodsPerYear = new Map([
  ["day", 365],
  ["week", 52],
  ["month", 12],
  ["year", 1],
]);

type Ratio = { numerator: bigint; denominator: bigint };

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  while (right !== 0n) {
    [left, right] = [right, left % right];
  }
  return left;
}

function addRatio(left: Ratio, right: Ratio): Ratio {
  const common = greatestCommonDivisor(left.denominator, right.denominator);
  const numerator =
    left.numerator * (right.denominator / common) + right.numerator * (left.denominator / common);
  const denominator = left.denominator * (right.denominator / common);
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function roundedMinorAmount({ numerator, denominator }: Ratio): number {
  const rounded = (numerator * 2n + denominator) / (denominator * 2n);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Stripe recurring revenue exceeds the supported range.");
  }
  return Number(rounded);
}

export async function readStripeRecurringRevenue(
  stripe: Pick<Stripe, "subscriptions">,
  owns: (subscription: Stripe.Subscription) => Promise<boolean>,
) {
  const totals = new Map<string, { monthlyAmount: Ratio; subscriptions: number }>();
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
      const monthlyAmount = {
        numerator: BigInt(price.unit_amount) * BigInt(item.quantity) * BigInt(annualPeriods),
        denominator: 12n * BigInt(interval.interval_count),
      };
      const existing = totals.get(currency) ?? {
        monthlyAmount: { numerator: 0n, denominator: 1n },
        subscriptions: 0,
      };
      existing.monthlyAmount = addRatio(existing.monthlyAmount, monthlyAmount);
      existing.subscriptions += 1;
      roundedMinorAmount(existing.monthlyAmount);
      totals.set(currency, existing);
    }
    if (!result.has_more) {
      return {
        unsupported,
        byCurrency: [...totals]
          .toSorted(([left], [right]) => left.localeCompare(right))
          .map(([currency, { monthlyAmount, subscriptions }]) => ({
            currency,
            amount: roundedMinorAmount(monthlyAmount),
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

/** Count owned past-due subscriptions and show a bounded, customer-free price preview. */
export async function readStripePastDueSubscriptions(
  stripe: Pick<Stripe, "subscriptions">,
  owns: (subscription: Stripe.Subscription) => Promise<boolean>,
) {
  const prices: Array<{
    currency: string;
    amount: number;
    interval: string;
    intervalCount: number;
  }> = [];
  let count = 0;
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await stripe.subscriptions.list({
      status: "past_due",
      limit: 100,
      ...(after ? { starting_after: after } : null),
    });
    for (const subscription of result.data) {
      if (subscription.status !== "past_due" || !(await owns(subscription))) {
        continue;
      }
      count++;
      if (
        prices.length >= 5 ||
        subscription.items.has_more ||
        subscription.items.data.length !== 1
      ) {
        continue;
      }
      const item = subscription.items.data[0];
      const price = item?.price;
      const recurring = price?.recurring;
      if (
        price?.billing_scheme !== "per_unit" ||
        !recurring ||
        recurring.usage_type !== "licensed" ||
        price.transform_quantity ||
        price.unit_amount === null ||
        !Number.isSafeInteger(price.unit_amount) ||
        price.unit_amount < 0 ||
        !item.quantity ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        !Number.isSafeInteger(recurring.interval_count) ||
        recurring.interval_count < 1 ||
        !/^[a-z]{3}$/.test(price.currency)
      ) {
        continue;
      }
      const amount = price.unit_amount * item.quantity;
      if (!Number.isSafeInteger(amount)) {
        continue;
      }
      prices.push({
        amount,
        currency: price.currency.toUpperCase(),
        interval: recurring.interval,
        intervalCount: recurring.interval_count,
      });
    }
    if (!result.has_more) {
      return { count, prices };
    }
    after = result.data.at(-1)?.id;
    if (!after) {
      break;
    }
  }
  throw new Error("Stripe past-due subscriptions exceeded the report scan limit.");
}

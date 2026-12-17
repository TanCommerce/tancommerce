import { Fragment } from "react";
import { formatMoney } from "tancommerce/money";

export type CheckoutTaxBreakdownForDisplay = Readonly<{
  lines: ReadonlyArray<{
    taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  }>;
  shipping: { taxes: ReadonlyArray<{ rateId: number | string; amount: number }> };
}>;

export type CheckoutTaxDisplayLine = Readonly<{ label: string; amount: number }>;

export function buildCheckoutTaxDisplayLines(input: {
  total: number;
  display: "single" | "itemized";
  breakdown?: CheckoutTaxBreakdownForDisplay;
  names?: ReadonlyArray<{ rateId: string; name: string }>;
}): Array<CheckoutTaxDisplayLine> {
  const single = [{ label: "Tax", amount: input.total }];
  if (input.display === "single" || !input.breakdown) {
    return single;
  }

  const names = new Map(input.names?.map(({ rateId, name }) => [rateId, name]));
  const amounts = new Map<string, bigint>();
  for (const rate of [
    ...input.breakdown.lines.flatMap(({ taxes }) => taxes),
    ...input.breakdown.shipping.taxes,
  ]) {
    if (!Number.isSafeInteger(rate.amount) || rate.amount < 0) {
      return single;
    }
    const label = names.get(String(rate.rateId))?.trim().slice(0, 128);
    if (!label) {
      return single;
    }
    amounts.set(label, (amounts.get(label) ?? 0n) + BigInt(rate.amount));
  }

  const totalFromRates = [...amounts.values()].reduce((sum, value) => sum + value, 0n);
  if (
    totalFromRates !== BigInt(input.total) ||
    totalFromRates > BigInt(Number.MAX_SAFE_INTEGER) ||
    amounts.size === 0
  ) {
    return single;
  }

  return [...amounts].map(([label, amount]) => ({ label, amount: Number(amount) }));
}

export function CheckoutTaxRows({
  currency,
  lines,
}: {
  currency: string;
  lines: ReadonlyArray<CheckoutTaxDisplayLine>;
}) {
  return lines.map(({ label, amount }) => (
    <Fragment key={label}>
      <dt>{label}</dt>
      <dd>{formatMoney({ amount, currency })}</dd>
    </Fragment>
  ));
}

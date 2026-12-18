import { Fragment } from "react";
import { formatMoney } from "tancommerce/money";
import type { TaxPriceBasis } from "tancommerce";

export type CheckoutTaxBreakdownForDisplay = Readonly<{
  priceBasis?: TaxPriceBasis;
  lines: ReadonlyArray<{
    variantId?: string;
    taxClass?: string;
    baseTaxAmount?: number;
    amount?: number;
    netAmount?: number;
    grossAmount?: number;
    taxAmount?: number;
    taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  }>;
  shipping: {
    amount?: number;
    netAmount?: number;
    grossAmount?: number;
    taxAmount?: number;
    taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  };
  taxAmount?: number;
}>;

export type CheckoutTaxDisplayLine = Readonly<{ label: string; amount: number }>;

export type CheckoutTaxPriceDisplay = Readonly<{
  available: boolean;
  lineAmounts: ReadonlyMap<string, number>;
  shippingAmount: number;
}>;

type DetailedCheckoutTaxBreakdown = Readonly<{
  priceBasis?: TaxPriceBasis;
  lines: ReadonlyArray<{
    variantId: string;
    taxClass?: string;
    baseTaxAmount?: number;
    amount: number;
    netAmount: number;
    grossAmount: number;
    taxAmount: number;
    taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  }>;
  shipping: {
    amount: number;
    netAmount: number;
    grossAmount: number;
    taxAmount: number;
    taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  };
  taxAmount: number;
}>;

function hasDetailedTaxAmounts(
  breakdown: CheckoutTaxBreakdownForDisplay,
): breakdown is DetailedCheckoutTaxBreakdown {
  return (
    breakdown.taxAmount !== undefined &&
    breakdown.shipping.amount !== undefined &&
    breakdown.shipping.netAmount !== undefined &&
    breakdown.shipping.grossAmount !== undefined &&
    breakdown.shipping.taxAmount !== undefined &&
    breakdown.lines.every(
      (line) =>
        line.variantId !== undefined &&
        line.amount !== undefined &&
        line.netAmount !== undefined &&
        line.grossAmount !== undefined &&
        line.taxAmount !== undefined,
    )
  );
}

/** Use the trusted quote breakdown for presentation while leaving the payable quote untouched. */
export function buildCheckoutTaxPriceDisplay(input: {
  displayBasis: TaxPriceBasis;
  priceBasis: TaxPriceBasis;
  items: ReadonlyArray<{ variantId: string; lineSubtotal: number }>;
  shippingAmount: number;
  taxAmount: number;
  breakdown?: CheckoutTaxBreakdownForDisplay;
}): CheckoutTaxPriceDisplay {
  const fallback = {
    available: input.displayBasis === input.priceBasis,
    lineAmounts: new Map(input.items.map((item) => [item.variantId, item.lineSubtotal])),
    shippingAmount: input.shippingAmount,
  };
  if (!input.breakdown) {
    return fallback;
  }

  const breakdownPriceBasis = input.breakdown.priceBasis ?? "exclusive";
  if (!hasDetailedTaxAmounts(input.breakdown)) {
    return fallback;
  }
  const lines = new Map(input.breakdown.lines.map((line) => [line.variantId, line]));
  if (
    lines.size !== input.items.length ||
    input.items.some((item) => {
      const line = lines.get(item.variantId);
      return (
        !line ||
        line.amount !== item.lineSubtotal ||
        BigInt(line.netAmount) + BigInt(line.taxAmount) !== BigInt(line.grossAmount) ||
        (breakdownPriceBasis === "inclusive" &&
          (line.baseTaxAmount === undefined
            ? line.amount !== line.grossAmount
            : line.baseTaxAmount > line.amount ||
              BigInt(line.amount) - BigInt(line.baseTaxAmount) !== BigInt(line.netAmount))) ||
        (breakdownPriceBasis === "exclusive" && line.amount !== line.netAmount)
      );
    }) ||
    BigInt(input.breakdown.shipping.netAmount) + BigInt(input.breakdown.shipping.taxAmount) !==
      BigInt(input.breakdown.shipping.grossAmount) ||
    input.breakdown.shipping.amount !== input.shippingAmount ||
    input.breakdown.taxAmount !== input.taxAmount
  ) {
    return fallback;
  }

  const calculatedTax =
    input.breakdown.lines.reduce((total, line) => total + BigInt(line.taxAmount), 0n) +
    BigInt(input.breakdown.shipping.taxAmount);
  if (calculatedTax !== BigInt(input.taxAmount)) {
    return fallback;
  }

  return {
    available: true,
    lineAmounts: new Map(
      input.breakdown.lines.map((line) => [
        line.variantId,
        input.displayBasis === "inclusive" ? line.grossAmount : line.netAmount,
      ]),
    ),
    shippingAmount:
      input.displayBasis === "inclusive"
        ? input.breakdown.shipping.grossAmount
        : input.breakdown.shipping.netAmount,
  };
}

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
  inclusive = false,
}: {
  currency: string;
  lines: ReadonlyArray<CheckoutTaxDisplayLine>;
  inclusive?: boolean;
}) {
  return lines.map(({ label, amount }) => (
    <Fragment key={label}>
      <dt>{inclusive ? `${label} included in prices` : label}</dt>
      <dd>{formatMoney({ amount, currency })}</dd>
    </Fragment>
  ));
}

export function TaxDisplayNotice({ message }: { message: string }) {
  return message ? (
    <p role="status" className="m-0 text-sm text-muted-foreground">
      {message}
    </p>
  ) : null;
}

import { Fragment } from "react";
import { PresentedMoney } from "./currency-presentation.tsx";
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

export type CheckoutFeeForDisplay = Readonly<{
  id: string;
  name: string;
  amount: number;
  taxable: boolean;
  taxClass: string | null;
  taxes: ReadonlyArray<{ rateId: number | string; amount: number }>;
  taxAmount: number;
  grossAmount: number;
}>;

export type CheckoutTaxDisplayLine = Readonly<{ label: string; amount: number }>;

export type CheckoutTaxPriceDisplay = Readonly<{
  available: boolean;
  lineAmounts: ReadonlyMap<string, number>;
  shippingAmount: number;
  feeAmounts: ReadonlyMap<string, number>;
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
  fees?: ReadonlyArray<CheckoutFeeForDisplay>;
  breakdown?: CheckoutTaxBreakdownForDisplay;
}): CheckoutTaxPriceDisplay {
  const fallback = {
    available: input.displayBasis === input.priceBasis,
    lineAmounts: new Map(input.items.map((item) => [item.variantId, item.lineSubtotal])),
    shippingAmount: input.shippingAmount,
    feeAmounts: new Map(
      (input.fees ?? []).map((fee) => [
        fee.id,
        input.displayBasis === "inclusive" ? fee.grossAmount : fee.amount,
      ]),
    ),
  };
  if (!input.breakdown) {
    return fallback;
  }

  const breakdownPriceBasis = input.breakdown.priceBasis ?? "exclusive";
  if (!hasDetailedTaxAmounts(input.breakdown)) {
    return fallback;
  }
  const fees = input.fees ?? [];
  const feeIds = new Set<string>();
  for (const fee of fees) {
    if (
      fee.taxes.some(
        (tax) =>
          !Number.isSafeInteger(tax.amount) ||
          tax.amount < 0 ||
          (typeof tax.rateId === "string"
            ? tax.rateId.length === 0
            : !Number.isSafeInteger(tax.rateId) || tax.rateId <= 0),
      )
    ) {
      return fallback;
    }
    const taxTotal = fee.taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n);
    if (
      !fee.id.trim() ||
      feeIds.has(fee.id) ||
      !Number.isSafeInteger(fee.amount) ||
      fee.amount < 0 ||
      !Number.isSafeInteger(fee.taxAmount) ||
      fee.taxAmount < 0 ||
      !Number.isSafeInteger(fee.grossAmount) ||
      BigInt(fee.amount) + BigInt(fee.taxAmount) !== BigInt(fee.grossAmount) ||
      taxTotal !== BigInt(fee.taxAmount) ||
      (!fee.taxable && (fee.taxClass !== null || fee.taxAmount !== 0 || fee.taxes.length > 0)) ||
      (fee.taxable && fee.taxClass === null)
    ) {
      return fallback;
    }
    feeIds.add(fee.id);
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
    BigInt(input.breakdown.shipping.taxAmount) +
    fees.reduce((total, fee) => total + BigInt(fee.taxAmount), 0n);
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
    feeAmounts: new Map(
      fees.map((fee) => [
        fee.id,
        input.displayBasis === "inclusive" ? fee.grossAmount : fee.amount,
      ]),
    ),
  };
}

export function buildCheckoutTaxDisplayLines(input: {
  total: number;
  display: "single" | "itemized";
  breakdown?: CheckoutTaxBreakdownForDisplay;
  fees?: ReadonlyArray<CheckoutFeeForDisplay>;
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
    ...(input.fees ?? []).flatMap(({ taxes }) => taxes),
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
      <dd>
        <PresentedMoney value={{ amount, currency }} />
      </dd>
    </Fragment>
  ));
}

export function CheckoutFeeRows({
  currency,
  fees,
  amounts,
  available,
}: {
  currency: string;
  fees: ReadonlyArray<CheckoutFeeForDisplay>;
  amounts: Readonly<Record<string, number>>;
  available: boolean;
}) {
  return fees.map((fee) => (
    <Fragment key={fee.id}>
      <dt>Fee: {fee.name}</dt>
      <dd>
        {available ? (
          <PresentedMoney value={{ amount: amounts[fee.id] ?? fee.amount, currency }} />
        ) : (
          "Unavailable"
        )}
      </dd>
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

import { currencyMinorUnitDigits } from "./currency-minor-units.ts";

/**
 * Integer minor-unit money. No floats. Cross-currency arithmetic throws.
 */

export type Money = {
  currency: string;
  /** Integer amount in the currency's minor units (e.g. cents). */
  amount: number;
};

const CURRENCY = /^[A-Z]{3}$/;

export function money(currency: string, amount: number): Money {
  const code = currency.trim().toUpperCase();
  if (!CURRENCY.test(code)) {
    throw new Error(`Invalid currency code: "${currency}"`);
  }
  if (!Number.isInteger(amount)) {
    throw new Error(`Money amount must be an integer minor unit, got ${amount}`);
  }
  return { currency: code, amount };
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(
      `Cross-currency arithmetic is not supported (${a.currency} vs ${b.currency}). Merchants price per currency; no FX.`,
    );
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.currency, a.amount + b.amount);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.currency, a.amount - b.amount);
}

export function multiply(a: Money, factor: number): Money {
  if (!Number.isFinite(factor)) {
    throw new Error(`Invalid money factor: ${factor}`);
  }
  return money(a.currency, Math.round(a.amount * factor));
}

export function sum(currency: string, amounts: Array<number>): Money {
  return money(
    currency,
    amounts.reduce((total, value) => {
      if (!Number.isInteger(value)) {
        throw new Error(`Money amount must be an integer minor unit, got ${value}`);
      }
      return total + value;
    }, 0),
  );
}

export function formatMoney(
  value: Money,
  locale = "en-US",
  fractionDigits = currencyMinorUnitDigits(value.currency),
): string {
  const major = value.amount / 10 ** fractionDigits;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(major);
}

export function zero(currency: string): Money {
  return money(currency, 0);
}

export function isZero(value: Money): boolean {
  return value.amount === 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amount === b.amount;
}

export {
  formatPresentedMoney,
  currencyPresentationSchema,
  defaultCurrencyPresentation,
} from "./currency-presentation.ts";
export type { CurrencyPresentation } from "./currency-presentation.ts";

import { z } from "zod";
import { currencyMinorUnitDigits } from "./currency-minor-units.ts";
import type { Money } from "./money.ts";

export const STORE_CURRENCY_PRESENTATION_ID = "currency-presentation";
export const STORE_CURRENCY_PRESENTATION_KEY = "currency_presentation";

export const currencyPresentationSchema = z
  .strictObject({
    position: z.enum(["left", "right", "left_space", "right_space"]),
    decimalSeparator: z.enum([".", ","]),
    groupSeparator: z.enum([",", ".", " ", ""]),
    fractionDigits: z.int().min(0).max(4),
  })
  .refine((value) => value.decimalSeparator !== value.groupSeparator, {
    message: "Decimal and grouping separators must differ.",
  });

export type CurrencyPresentation = z.infer<typeof currencyPresentationSchema>;

export const defaultCurrencyPresentation: CurrencyPresentation = {
  position: "left",
  decimalSeparator: ".",
  groupSeparator: ",",
  fractionDigits: 2,
};

/** Format the existing minor-unit amount. This never converts or changes money. */
export function formatPresentedMoney(
  value: Money,
  settings: CurrencyPresentation,
  minorUnitDigits?: number,
): string {
  const parsed = currencyPresentationSchema.parse(settings);
  if (!/^[A-Z]{3}$/.test(value.currency)) {
    throw new Error("Invalid money presentation input.");
  }
  const unitDigits = minorUnitDigits ?? currencyMinorUnitDigits(value.currency);
  if (
    !Number.isSafeInteger(value.amount) ||
    !Number.isInteger(unitDigits) ||
    unitDigits < 0 ||
    unitDigits > 4
  ) {
    throw new Error("Invalid money presentation input.");
  }
  const parts = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).formatToParts(0);
  const symbol = parts.find((part) => part.type === "currency")?.value ?? value.currency;
  const amount = BigInt(Math.abs(value.amount));
  const scale = 10n ** BigInt(unitDigits);
  const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })
    .formatToParts(amount / scale)
    .map((part) => (part.type === "group" ? parsed.groupSeparator : part.value))
    .join("");
  const digits = Math.max(parsed.fractionDigits, unitDigits);
  const fraction = (amount % scale).toString().padStart(unitDigits, "0").padEnd(digits, "0");
  const number = digits ? whole + parsed.decimalSeparator + fraction : whole;
  const space = parsed.position.endsWith("_space") ? " " : "";
  const formatted = parsed.position.startsWith("left")
    ? symbol + space + number
    : number + space + symbol;
  return value.amount < 0 ? "-" + formatted : formatted;
}

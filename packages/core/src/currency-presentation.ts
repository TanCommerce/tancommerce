import { z } from "zod";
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
  minorUnitDigits = 2,
): string {
  const parsed = currencyPresentationSchema.parse(settings);
  if (
    !Number.isSafeInteger(value.amount) ||
    !/^[A-Z]{3}$/.test(value.currency) ||
    !Number.isInteger(minorUnitDigits) ||
    minorUnitDigits < 0 ||
    minorUnitDigits > 4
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
  const scale = 10n ** BigInt(minorUnitDigits);
  const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })
    .formatToParts(amount / scale)
    .map((part) => (part.type === "group" ? parsed.groupSeparator : part.value))
    .join("");
  const digits = Math.max(parsed.fractionDigits, minorUnitDigits);
  const fraction = (amount % scale).toString().padStart(minorUnitDigits, "0").padEnd(digits, "0");
  const number = digits ? whole + parsed.decimalSeparator + fraction : whole;
  const space = parsed.position.endsWith("_space") ? " " : "";
  const formatted = parsed.position.startsWith("left")
    ? symbol + space + number
    : number + space + symbol;
  return value.amount < 0 ? "-" + formatted : formatted;
}

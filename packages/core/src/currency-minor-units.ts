/** Resolve the standard minor-unit scale used for currency presentation. */
export function currencyMinorUnitDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/** Serialize a non-negative minor-unit amount as an exact, ungrouped decimal. */
export function formatCurrencyDecimal(amount: number, currency: string): string {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new TypeError("The amount must be a non-negative whole number of minor units.");
  }
  const digits = currencyMinorUnitDigits(currency);
  const minor = BigInt(amount);
  const scale = 10n ** BigInt(digits);
  const whole = String(minor / scale);
  return digits === 0 ? whole : whole + "." + String(minor % scale).padStart(digits, "0");
}

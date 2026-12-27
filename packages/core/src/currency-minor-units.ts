/** Resolve the standard minor-unit scale used for currency presentation. */
export function currencyMinorUnitDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

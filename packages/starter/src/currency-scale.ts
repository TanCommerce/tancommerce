/** Read the currency scale independently of the starter's installed core version. */
export function currencyScale(currency: string) {
  return (
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

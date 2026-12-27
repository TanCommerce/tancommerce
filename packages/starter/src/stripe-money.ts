import { formatMoney } from "tancommerce/money";

export function formatStripeMoney(row: { amount: number; currency: string }) {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency: row.currency });
  const currencyDigits = formatter.resolvedOptions().maximumFractionDigits;
  // Stripe stores ISK and UGX prices with two digits for backward compatibility.
  const stripeDigits = row.currency === "ISK" || row.currency === "UGX" ? 2 : (currencyDigits ?? 2);
  return formatMoney(row, "en-US", stripeDigits);
}

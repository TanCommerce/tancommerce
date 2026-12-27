import { createContext, useContext } from "react";
import { formatMoney, formatPresentedMoney } from "tancommerce/money";
import type { CurrencyPresentation, Money } from "tancommerce/money";

export const CurrencyPresentationContext = createContext<CurrencyPresentation | null>(null);

export function PresentedMoney({ value }: { value: Money }) {
  const settings = useContext(CurrencyPresentationContext);
  return <>{settings ? formatPresentedMoney(value, settings) : formatMoney(value)}</>;
}

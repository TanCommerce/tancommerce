import { formatMoney } from "tancommerce/money";
import type { Money } from "tancommerce/money";

/** Show the current price and, during a scheduled sale, its regular reference price. */
export function SalePrice({
  price,
  regularPrice,
  suffix = "",
}: {
  price: Money;
  regularPrice?: Money;
  suffix?: string;
}) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      {regularPrice ? (
        <>
          <span className="sr-only">Regular price</span>
          <del className="text-sm font-normal text-muted-foreground">
            {formatMoney(regularPrice)}
          </del>
          <span className="sr-only">Sale price</span>
          <ins className="font-semibold text-destructive no-underline">{formatMoney(price)}</ins>
        </>
      ) : (
        <span>{formatMoney(price)}</span>
      )}
      {suffix && <span className="text-sm font-normal text-muted-foreground">{suffix}</span>}
    </span>
  );
}

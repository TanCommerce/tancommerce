import { formatMoney } from "tancommerce/money";
import type { Money } from "tancommerce/money";

/** Show the current price and, during a scheduled sale, its regular reference price. */
export function SalePrice({ price, regularPrice }: { price: Money; regularPrice?: Money }) {
  if (!regularPrice) {
    return <span>{formatMoney(price)}</span>;
  }

  return (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      <span className="sr-only">Regular price</span>
      <del className="text-sm font-normal text-muted-foreground">{formatMoney(regularPrice)}</del>
      <span className="sr-only">Sale price</span>
      <ins className="font-semibold text-destructive no-underline">{formatMoney(price)}</ins>
    </span>
  );
}

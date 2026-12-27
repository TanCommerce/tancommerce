import { PresentedMoney } from "./currency-presentation.tsx";
import type { Money } from "tancommerce/money";
import type { TaxPriceSuffix } from "./tax-price-suffix.ts";
import { Fragment } from "react";

/** Show the current price and, during a scheduled sale, its regular reference price. */
export function SalePrice({
  price,
  regularPrice,
  suffix = "",
  taxSuffix,
}: {
  price: Money;
  regularPrice?: Money;
  suffix?: string;
  taxSuffix?: TaxPriceSuffix;
}) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      {regularPrice ? (
        <>
          <span className="sr-only">Regular price</span>
          <del className="text-sm font-normal text-muted-foreground">
            <PresentedMoney value={regularPrice} />
          </del>
          <span className="sr-only">Sale price</span>
          <ins className="font-semibold text-destructive no-underline">
            <PresentedMoney value={price} />
          </ins>
        </>
      ) : (
        <span>
          <PresentedMoney value={price} />
        </span>
      )}
      {taxSuffix ? (
        <span className="text-sm font-normal text-muted-foreground">
          {taxSuffix.template
            .split(/(\{price_(?:including|excluding)_tax\})/u)
            .map((part, index) => (
              <Fragment key={index}>
                {part === "{price_including_tax}" ? (
                  <PresentedMoney value={taxSuffix.includingTax} />
                ) : part === "{price_excluding_tax}" ? (
                  <PresentedMoney value={taxSuffix.excludingTax} />
                ) : (
                  part
                )}
              </Fragment>
            ))}
        </span>
      ) : suffix ? (
        <span className="text-sm font-normal text-muted-foreground">{suffix}</span>
      ) : null}
    </span>
  );
}

import type { TaxPriceSuffix } from "./tax-price-suffix.ts";
import type { Money } from "tancommerce/money";
import { SalePrice } from "./sale-price.tsx";

type ExternalAction = {
  url: string | null;
  label: string;
  price?: Money;
  taxPriceSuffix?: TaxPriceSuffix;
  regularPrice?: Money;
  onSale?: true;
};

/** Render the validated external projection supplied by a compatible core. */
export function ExternalProductAction({
  product,
  priceDisplaySuffix = "",
}: {
  product: { variants: ReadonlyArray<unknown>; external?: ExternalAction };
  priceDisplaySuffix?: string;
}) {
  const external = product.external;
  if (!external) {
    return null;
  }
  return (
    <div className="shop-external-action">
      {external.price && (
        <p>
          Listed price:{" "}
          <SalePrice
            price={external.price}
            regularPrice={external.onSale ? external.regularPrice : undefined}
            suffix={priceDisplaySuffix}
            taxSuffix={external.taxPriceSuffix}
          />
        </p>
      )}
      {external.url ? (
        <a href={external.url}>{external.label}</a>
      ) : (
        <span>External product unavailable</span>
      )}
    </div>
  );
}

import { PresentedMoney } from "./currency-presentation.tsx";
import type { Money } from "tancommerce/money";
import { SalePrice } from "./sale-price.tsx";

type ExternalAction = {
  url: string | null;
  label: string;
  price?: Money;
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
          {external.onSale && external.regularPrice ? (
            <SalePrice
              price={external.price}
              regularPrice={external.regularPrice}
              suffix={priceDisplaySuffix}
            />
          ) : (
            <>
              <strong>
                <PresentedMoney value={external.price} />
              </strong>
              {priceDisplaySuffix && <span> {priceDisplaySuffix}</span>}
            </>
          )}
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

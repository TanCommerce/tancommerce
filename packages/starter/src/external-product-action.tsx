import { formatMoney } from "tancommerce/money";
import type { Money } from "tancommerce/money";

type ExternalAction = { url: string | null; label: string; price?: Money };

/** Render the validated external projection supplied by a compatible core. */
export function ExternalProductAction({
  product,
}: {
  product: { variants: ReadonlyArray<unknown>; external?: ExternalAction };
}) {
  const external = product.external;
  if (!external) {
    return null;
  }
  return (
    <div className="shop-external-action">
      {external.price && (
        <p>
          Listed price: <strong>{formatMoney(external.price)}</strong>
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

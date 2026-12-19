import type { CatalogProduct } from "tancommerce/catalog";
import { SalePrice } from "./sale-price.tsx";
import { Badge } from "./components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./components/ui/card.tsx";
import { CartAction } from "./routes/cart-actions.tsx";
import { stockLabel } from "./catalog-view.ts";

/** Render grouped products as ordered, independently purchasable child lines. */
export function GroupedProductOptions({
  product,
  priceDisplaySuffix = "",
}: {
  product: Pick<CatalogProduct, "title" | "groupedChildren">;
  priceDisplaySuffix?: string;
}) {
  if (!product.groupedChildren?.length) {
    return <p role="status">No products are currently available in this group.</p>;
  }

  return (
    <section aria-label={`Products in ${product.title}`} className="flex flex-col gap-4">
      <h2 className="m-0 text-lg font-semibold">Choose from this group</h2>
      <ol className="flex list-none flex-col gap-4 p-0">
        {product.groupedChildren.map((child) => (
          <li key={child.id}>
            <Card>
              <CardHeader>
                <CardTitle>{child.title}</CardTitle>
                {child.description && <CardDescription>{child.description}</CardDescription>}
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {child.variants.map((variant) => (
                  <div
                    key={variant.id}
                    className="flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <strong>
                        <SalePrice
                          price={variant.price}
                          regularPrice={variant.regularPrice}
                          suffix={priceDisplaySuffix}
                        />
                      </strong>
                      <Badge variant={variant.inStock ? "secondary" : "outline"}>
                        {stockLabel(variant)}
                      </Badge>
                    </div>
                    {variant.inStock && (
                      <CartAction variantId={variant.id} showQuantity initialQuantity={1} />
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
    </section>
  );
}

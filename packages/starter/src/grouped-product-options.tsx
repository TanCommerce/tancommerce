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
import { Button } from "./components/ui/button.tsx";
import { Input } from "./components/ui/input.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";
import { useState } from "react";
import { stockLabel } from "./catalog-view.ts";
import { quantityGuidanceFor, quantityGuidanceLines } from "./quantity-guidance.ts";
import type { QuantityGuidance } from "./quantity-guidance.ts";

/** Render grouped products as ordered, independently purchasable child lines. */
export function GroupedProductOptions({
  product,
  priceDisplaySuffix = "",
  quantityGuidance,
}: {
  product: Pick<CatalogProduct, "id" | "title" | "groupedChildren">;
  priceDisplaySuffix?: string;
  quantityGuidance?: Record<string, QuantityGuidance>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!product.groupedChildren?.length) {
    return <p role="status">No products are currently available in this group.</p>;
  }

  return (
    <form
      method="post"
      action="/checkout/cart"
      aria-label={`Products in ${product.title}`}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        if (!document.querySelector("[data-cart-drawer]")) {
          return;
        }
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        void fetch("/checkout/cart", { method: "POST", body: form })
          .then((response) => {
            if (!response.ok) {
              throw new Error("Could not add grouped products.");
            }
            window.dispatchEvent(new Event("tancommerce-cart-added"));
          })
          .catch(() => setError("Could not add these products. Please try again."))
          .finally(() => setBusy(false));
      }}
    >
      <input type="hidden" name="groupId" value={product.id} />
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
                          taxSuffix={variant.taxPriceSuffix}
                        />
                      </strong>
                      <Badge variant={variant.inStock ? "secondary" : "outline"}>
                        {stockLabel(variant)}
                      </Badge>
                    </div>
                    {quantityGuidanceLines(quantityGuidanceFor(quantityGuidance, variant.id)).map(
                      (line) => (
                        <p key={line} className="text-sm text-muted-foreground">
                          {line}
                        </p>
                      ),
                    )}
                    {variant.inStock && (
                      <Field className="w-24">
                        <FieldLabel htmlFor={`group-quantity-${product.id}-${variant.id}`}>
                          Quantity
                        </FieldLabel>
                        <Input
                          id={`group-quantity-${product.id}-${variant.id}`}
                          name={`groupQuantity:${variant.id}`}
                          type="number"
                          min="0"
                          step="1"
                          defaultValue="0"
                          required
                        />
                      </Field>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
      {product.groupedChildren.some((child) =>
        child.variants.some((variant) => variant.inStock),
      ) && (
        <Button type="submit" disabled={busy}>
          Add selected products to cart
        </Button>
      )}
      {error && (
        <p role="status" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

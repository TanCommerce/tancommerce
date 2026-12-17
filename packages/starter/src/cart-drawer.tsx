import { useEffect, useState } from "react";
import { ShoppingBagIcon } from "@phosphor-icons/react";
import { z } from "zod";
import type { RegisteredOpInput } from "@tanstack/cms-core";
import { useLiveQuery } from "@tanstack/react-db";
import { formatMoney } from "tancommerce/money";
import type { Money } from "tancommerce/money";
import { Button } from "./components/ui/button.tsx";
import { ProductImage } from "./product-image.tsx";
import { cartSchema, createPrivateCartCollection } from "./cart-collection.ts";
import { loadCartProducts } from "./cart-products.functions.ts";
import { SalePrice } from "./sale-price.tsx";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./components/ui/sheet.tsx";

type SetCartItemInput = RegisteredOpInput<"tancommerceSetCartItem">;
type Product = {
  id: string;
  title: string;
  image: string | null;
  variants?: Array<{ id: string; price?: Money; regularPrice?: Money }>;
};

export function CartDrawer({
  products,
  priceDisplaySuffix = "",
}: {
  products: Array<Product>;
  priceDisplaySuffix?: string;
}) {
  const [collection] = useState(() => createPrivateCartCollection());
  const { data, isLoadingError, isSyncError } = useLiveQuery({
    query: (q) => q.from({ cart: collection }),
  });
  const cart = data?.[0]?.cart ?? { items: [], currency: null };
  const [cartProducts, setCartProducts] = useState<Array<Product>>([]);
  const productIds = JSON.stringify([...new Set(cart.items.map((item) => item.productId))].sort());
  useEffect(() => {
    let active = true;
    const ids = z.array(z.string()).parse(JSON.parse(productIds));
    async function loadPages() {
      const products: Array<Product> = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        if (!active) {
          break;
        }
        products.push(
          ...(await loadCartProducts({ data: { ids: ids.slice(offset, offset + 100) } })),
        );
      }
      return products;
    }
    void loadPages()
      .then((items) => {
        if (active) {
          setCartProducts(items);
        }
      })
      .catch(() => {
        if (active) {
          setCartProducts([]);
        }
      });
    return () => {
      active = false;
    };
  }, [productIds]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const update = () => {
      setOpen(true);
      void collection.utils
        .refetch({ throwOnError: true })
        .then(() => setError(""))
        .catch(() => setError("Your cart could not be loaded. Try again."));
    };
    window.addEventListener("tancommerce-cart-added", update);
    return () => window.removeEventListener("tancommerce-cart-added", update);
  }, [collection]);
  async function updateItem(variantId: string, quantity: number) {
    setBusy(true);
    setError("");
    const input: SetCartItemInput = { variantId, quantity };
    try {
      const response = await fetch("/api/cms/v1/ops/tancommerceSetCartItem", {
        method: "POST",
        referrerPolicy: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        throw new Error("The cart could not be updated.");
      }
      const body: unknown = await response.json();
      z.object({ result: cartSchema }).parse(body);
      await collection.utils.refetch({ throwOnError: true });
    } catch {
      setError("The cart could not be updated. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  const count = cart.items.reduce((total, item) => total + item.quantity, 0);
  const subtotal = cart.items.reduce((total, item) => total + item.unitAmount * item.quantity, 0);
  return (
    <div data-cart-drawer>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger
          render={
            <Button
              variant="outline"
              aria-label={`Cart, ${count} ${count === 1 ? "item" : "items"}`}
            />
          }
        >
          <ShoppingBagIcon data-icon="inline-start" aria-hidden="true" /> Cart ({count})
        </SheetTrigger>
        <SheetContent aria-label="Your cart">
          <SheetHeader>
            <SheetTitle>Your cart</SheetTitle>
            <SheetDescription>Review your items before checkout.</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6">
            {cart.items.length === 0 && (
              <p className="text-muted-foreground">Your cart is empty.</p>
            )}
            {cart.items.map((item) => {
              const product =
                cartProducts.find((entry) => entry.id === item.productId) ??
                products.find((entry) => entry.id === item.productId);
              const variant = product?.variants?.find((entry) => entry.id === item.variantId);
              const salePriceMatchesCart = variant?.price?.amount === item.unitAmount;
              const totalRegularPrice =
                salePriceMatchesCart && variant?.regularPrice
                  ? {
                      currency: item.currency,
                      amount: variant.regularPrice.amount * item.quantity,
                    }
                  : undefined;
              return (
                <div key={item.variantId} className="flex gap-3 border-b border-border pb-4">
                  {product?.image && (
                    <ProductImage
                      src={product.image}
                      alt=""
                      width={64}
                      className="size-16 rounded-md object-cover"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <strong>{product?.title ?? item.variantId}</strong>
                    <SalePrice
                      price={{
                        amount: item.unitAmount * item.quantity,
                        currency: item.currency,
                      }}
                      regularPrice={totalRegularPrice}
                      suffix={priceDisplaySuffix}
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="icon-sm"
                        disabled={busy}
                        aria-label={`Decrease ${product?.title ?? item.variantId}`}
                        onClick={() => void updateItem(item.variantId, item.quantity - 1)}
                      >
                        −
                      </Button>
                      <span aria-label={`Quantity ${item.quantity}`}>{item.quantity}</span>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        disabled={busy}
                        aria-label={`Increase ${product?.title ?? item.variantId}`}
                        onClick={() => void updateItem(item.variantId, item.quantity + 1)}
                      >
                        +
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={busy}
                        aria-label={`Remove ${product?.title ?? item.variantId}`}
                        onClick={() => void updateItem(item.variantId, 0)}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
            {(error || isLoadingError || isSyncError) && (
              <p role="status" className="text-destructive">
                {error || "Your cart could not be loaded. Please try again."}
              </p>
            )}
          </div>
          <SheetFooter>
            {cart.currency && (
              <div className="flex justify-between">
                <strong>Subtotal</strong>
                <strong>{formatMoney({ amount: subtotal, currency: cart.currency })}</strong>
              </div>
            )}
            <p className="text-sm text-muted-foreground">
              Prices and totals are confirmed at checkout.
            </p>
            <Button render={<a href="/checkout" />}>Go to checkout</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}

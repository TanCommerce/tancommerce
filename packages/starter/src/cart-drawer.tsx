import { bundleCartLine } from "./bundle-storefront.ts";
import { productAddOnSelectionLines } from "./product-add-ons.ts";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { ShoppingBagIcon } from "@phosphor-icons/react";
import { z } from "zod";
import type { RegisteredOpInput } from "@tanstack/cms-core";
import { useLiveQuery } from "@tanstack/react-db";
import { PresentedMoney } from "./currency-presentation.tsx";
import type { Money } from "tancommerce/money";
import { Button } from "./components/ui/button.tsx";
import { ProductImage } from "./product-image.tsx";
import { cartSchema, createPrivateCartCollection } from "./cart-collection.ts";
import {
  loadCartOrderQuantityGuidance,
  loadCartQuantityGuidance,
} from "./quantity-guidance.functions.ts";
import { orderQuantityGuidanceLines, quantityGuidanceLines } from "./quantity-guidance.ts";
import type { OrderQuantityGuidance, QuantityGuidance } from "./quantity-guidance.ts";
import { useSavedCartItems } from "./saved-cart-items.ts";
import { loadCartProducts } from "./cart-products.functions.ts";
import { loadCartTaxPresentation } from "./cart-tax-presentation.functions.ts";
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
  taxDisplayMessage = "",
}: {
  products: Array<Product>;
  taxDisplayMessage?: string;
}) {
  const [collection] = useState(() => createPrivateCartCollection());
  const { data, isLoadingError, isSyncError } = useLiveQuery({
    query: (q) => q.from({ cart: collection }),
  });
  const cart = data?.[0]?.cart ?? { items: [], currency: null };
  const getCartTaxPresentation = useServerFn(loadCartTaxPresentation);
  const [loadedCartTaxPresentation, setLoadedCartTaxPresentation] = useState<{
    cartSignature: string;
    result: Awaited<ReturnType<typeof loadCartTaxPresentation>>;
  } | null>(null);
  const [cartProducts, setCartProducts] = useState<Array<Product>>([]);
  const productIds = JSON.stringify([...new Set(cart.items.map((item) => item.productId))].sort());
  const cartSignature = JSON.stringify(
    cart.items
      .map((item) => ({
        variantId: item.variantId,
        unitAmount: item.unitAmount,
        lineAdjustment: item.lineAdjustment,
        configuration: item.configuration,
        quantity: item.quantity,
      }))
      .sort((left, right) => left.variantId.localeCompare(right.variantId)),
  );
  const variantIds = JSON.stringify([...new Set(cart.items.map((item) => item.variantId))].sort());
  const [orderGuidance, setOrderGuidance] = useState<{
    signature: string;
    rule: OrderQuantityGuidance | null;
  } | null>(null);
  useEffect(() => {
    let active = true;
    if (cart.items.length > 0) {
      void loadCartOrderQuantityGuidance()
        .then((rule) => {
          if (active) {
            setOrderGuidance({ signature: cartSignature, rule });
          }
        })
        .catch(() => {
          if (active) {
            setOrderGuidance(null);
          }
        });
    }
    return () => {
      active = false;
    };
  }, [cartSignature, cart.items.length]);
  const [guidance, setGuidance] = useState<{
    ids: string;
    rules: Record<string, QuantityGuidance>;
  } | null>(null);
  useEffect(() => {
    let active = true;
    const ids = z.array(z.string()).parse(JSON.parse(variantIds));
    async function loadPages() {
      const entries: Array<[string, QuantityGuidance]> = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        if (!active) {
          break;
        }
        const rules = await loadCartQuantityGuidance({
          data: { variantIds: ids.slice(offset, offset + 100) },
        });
        entries.push(...Object.entries(rules));
      }
      return Object.fromEntries(entries);
    }
    void loadPages()
      .then((rules) => {
        if (active) {
          setGuidance({ ids: variantIds, rules });
        }
      })
      .catch(() => {
        if (active) {
          setGuidance(null);
        }
      });
    return () => {
      active = false;
    };
  }, [variantIds]);
  const cartTaxPresentation =
    loadedCartTaxPresentation?.cartSignature === cartSignature
      ? loadedCartTaxPresentation.result
      : null;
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
  useEffect(() => {
    if (cart.items.length === 0) {
      return;
    }
    let active = true;
    void getCartTaxPresentation()
      .then((presentation) => {
        if (active) {
          setLoadedCartTaxPresentation({ cartSignature, result: presentation });
        }
      })
      .catch(() => {
        if (active) {
          setLoadedCartTaxPresentation({
            cartSignature,
            result: {
              available: false,
              message: "Tax-adjusted cart prices are unavailable. Review the order at checkout.",
            },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [cart.items.length, cartSignature, getCartTaxPresentation]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const savedCart = useSavedCartItems(open, cartSignature, async () => {
    await collection.utils.refetch({ throwOnError: true });
  });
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
  async function updateItem(variantId: string, quantity: number, bundle = false) {
    setBusy(true);
    setError("");
    const input: SetCartItemInput = { variantId, quantity };
    try {
      const operation = bundle
        ? quantity === 0
          ? "tancommerceRemoveCartBundle"
          : "tancommerceSetCartBundleQuantity"
        : "tancommerceSetCartItem";
      const response = await fetch("/api/cms/v1/ops/" + operation, {
        method: "POST",
        referrerPolicy: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bundle && quantity === 0 ? { variantId } : input),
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
  const cartTaxMatches = Boolean(
    cartTaxPresentation?.available &&
    cartTaxPresentation.currency === cart.currency &&
    cartTaxPresentation.lines.length === cart.items.length &&
    cart.items.every((item) =>
      cartTaxPresentation.lines.some(
        (line) =>
          line.variantId === item.variantId &&
          line.unitAmount === item.unitAmount &&
          (line.lineAdjustment ?? 0) === (item.lineAdjustment ?? 0) &&
          line.quantity === item.quantity &&
          line.amount !== null &&
          line.originalAmount !== null &&
          item.currency === cartTaxPresentation.currency,
      ),
    ),
  );
  const cartTaxLines = cartTaxPresentation?.available ? cartTaxPresentation.lines : [];
  return (
    <div data-cart-drawer>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            savedCart.reset();
          }
        }}
      >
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
            {taxDisplayMessage && (
              <p role="status" className="px-6 text-sm text-muted-foreground">
                {taxDisplayMessage}
              </p>
            )}
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6">
            {cart.items.length === 0 && (
              <p className="text-muted-foreground">Your cart is empty.</p>
            )}
            {cart.items.map((item) => {
              const product =
                cartProducts.find((entry) => entry.id === item.productId) ??
                products.find((entry) => entry.id === item.productId);
              const bundleLine = bundleCartLine(item.configuration);
              const variant = product?.variants?.find((entry) => entry.id === item.variantId);
              const cartLine = cartTaxPresentation?.available
                ? cartTaxLines.find((line) => line.variantId === item.variantId)
                : undefined;
              const salePriceMatchesCart = variant?.price?.amount === item.unitAmount;
              const totalRegularPrice =
                cartTaxMatches &&
                cartTaxPresentation?.available &&
                cartTaxPresentation.taxPriceBasis === cartTaxPresentation.taxDisplayCart &&
                salePriceMatchesCart &&
                cartLine?.amount === cartLine?.originalAmount &&
                variant?.regularPrice
                  ? {
                      currency: item.currency,
                      amount:
                        variant.regularPrice.amount * item.quantity + (item.lineAdjustment ?? 0),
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
                    {productAddOnSelectionLines(item.configuration).map(({ key, text }) => (
                      <p key={key} className="m-0 text-sm text-muted-foreground">
                        {text}
                      </p>
                    ))}
                    {quantityGuidanceLines(
                      guidance?.ids === variantIds && Object.hasOwn(guidance.rules, item.variantId)
                        ? guidance.rules[item.variantId]
                        : null,
                    ).map((line) => (
                      <p key={line} className="m-0 text-sm text-muted-foreground">
                        {line}
                      </p>
                    ))}
                    {item.backorderNotice && (
                      <p role="status" className="m-0 text-sm text-muted-foreground">
                        Some or all of this quantity may be backordered. Final stock allocation is
                        checked at checkout.
                      </p>
                    )}
                    {cartTaxMatches && cartTaxPresentation?.available ? (
                      <>
                        <SalePrice
                          price={{
                            amount: cartLine?.amount ?? 0,
                            currency: item.currency,
                          }}
                          regularPrice={totalRegularPrice}
                          suffix={cartTaxPresentation.priceDisplaySuffix}
                        />
                        {cartLine && cartLine.amount !== cartLine.originalAmount && (
                          <p className="m-0 text-sm text-muted-foreground">
                            Before coupons{" "}
                            <PresentedMoney
                              value={{ amount: cartLine.originalAmount, currency: item.currency }}
                            />
                          </p>
                        )}
                      </>
                    ) : (
                      <p role="status" className="m-0 text-sm text-muted-foreground">
                        {cartTaxPresentation && !cartTaxPresentation.available
                          ? cartTaxPresentation.message
                          : "Refreshing tax-adjusted prices…"}
                      </p>
                    )}
                    {bundleLine && !bundleLine.parent && (
                      <p className="text-sm text-muted-foreground">Part of a bundle</p>
                    )}
                    {(!bundleLine || bundleLine.parent) && (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={`Decrease ${product?.title ?? item.variantId}`}
                          onClick={() =>
                            void updateItem(
                              item.variantId,
                              (bundleLine?.quantity ?? item.quantity) - 1,
                              Boolean(bundleLine),
                            )
                          }
                        >
                          −
                        </Button>
                        <span aria-label={`Quantity ${bundleLine?.quantity ?? item.quantity}`}>
                          {bundleLine?.quantity ?? item.quantity}
                        </span>
                        <Button
                          variant="outline"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={`Increase ${product?.title ?? item.variantId}`}
                          onClick={() =>
                            void updateItem(
                              item.variantId,
                              (bundleLine?.quantity ?? item.quantity) + 1,
                              Boolean(bundleLine),
                            )
                          }
                        >
                          +
                        </Button>
                        {bundleLine?.parent && bundleLine.editable && (
                          <a
                            href={
                              "/products/" +
                              encodeURIComponent(item.productId) +
                              "?editBundle=" +
                              encodeURIComponent(item.variantId)
                            }
                            className="text-sm underline"
                          >
                            Edit bundle
                          </a>
                        )}
                        {savedCart.items && !bundleLine && (
                          <Button
                            variant="ghost"
                            disabled={busy || savedCart.busy}
                            onClick={() => void savedCart.change("save", item.variantId)}
                          >
                            Save for later
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Remove ${product?.title ?? item.variantId}`}
                          onClick={() => void updateItem(item.variantId, 0, Boolean(bundleLine))}
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {savedCart.items && savedCart.items.length > 0 && (
              <section aria-label="Saved for later" className="flex flex-col gap-3">
                <h3 className="font-semibold">Saved for later</h3>
                {savedCart.items.map((item) => (
                  <div
                    key={item.variantId}
                    className="flex flex-col gap-1 border-b border-border pb-3"
                  >
                    <strong>
                      {products.find((product) => product.id === item.productId)?.title ??
                        item.productId}
                    </strong>
                    <span>
                      Variation {item.variantId} · Quantity {item.quantity}
                    </span>
                    {item.attributeTermIds?.length ? (
                      <span>Selection {item.attributeTermIds.join(", ")}</span>
                    ) : null}
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        disabled={busy || savedCart.busy}
                        onClick={() => void savedCart.change("restore", item.variantId)}
                      >
                        Move to cart
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={busy || savedCart.busy}
                        onClick={() => void savedCart.change("remove", item.variantId)}
                      >
                        Remove saved item
                      </Button>
                    </div>
                  </div>
                ))}
              </section>
            )}
            {savedCart.message && <p role="status">{savedCart.message}</p>}
            {(error || isLoadingError || isSyncError) && (
              <p role="status" className="text-destructive">
                {error || "Your cart could not be loaded. Please try again."}
              </p>
            )}
          </div>
          <SheetFooter>
            {orderQuantityGuidanceLines(
              orderGuidance?.signature === cartSignature ? orderGuidance.rule : null,
              cart.currency,
            ).map((line) => (
              <p key={line} className="m-0 text-sm text-muted-foreground">
                {line}
              </p>
            ))}
            {cart.currency && cartTaxMatches && cartTaxPresentation?.available && (
              <div className="flex justify-between">
                <strong>Items after coupons</strong>
                <strong>
                  <PresentedMoney
                    value={{ amount: cartTaxPresentation.subtotal, currency: cart.currency }}
                  />
                </strong>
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

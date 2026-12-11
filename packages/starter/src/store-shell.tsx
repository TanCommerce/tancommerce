import { createServerFn } from "@tanstack/react-start";
import { ClientOnly } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { CatalogProduct } from "tancommerce/catalog";
import { CartDrawer } from "./cart-drawer.tsx";
import { DemoBanner } from "./demo-banner.tsx";

const loadNavigationCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const { readCatalog } = await import("tancommerce/catalog");
  return readCatalog();
});

export function StoreShell({
  children,
  products,
}: {
  children: ReactNode;
  products?: Array<CatalogProduct>;
}) {
  const [navigationProducts, setNavigationProducts] = useState<Array<CatalogProduct>>(
    products ?? [],
  );
  useEffect(() => {
    if (!products) {
      let active = true;
      void loadNavigationCatalog()
        .then((items) => {
          if (active) {
            setNavigationProducts(items);
          }
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }
  }, [products]);
  return (
    <div className="storefront mx-auto flex min-h-screen w-full max-w-7xl flex-col px-5 sm:px-8">
      <DemoBanner />
      <header className="flex min-h-16 items-center gap-6 border-b border-border">
        <a className="text-lg font-semibold tracking-tight text-foreground no-underline" href="/">
          TanCommerce
        </a>
        <nav
          className="hidden flex-1 items-center gap-6 text-sm text-muted-foreground sm:flex"
          aria-label="Main navigation"
        >
          <a href="/#shop">Shop</a>
          <a href="/checkout/recovery">Find an order</a>
        </nav>
        <div className="ml-auto">
          <ClientOnly fallback={<a href="/checkout">Cart</a>}>
            <CartDrawer products={products ?? navigationProducts} />
          </ClientOnly>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="mt-16 flex flex-wrap justify-between gap-8 border-t border-border py-10 text-sm">
        <div>
          <strong>TanCommerce</strong>
          <p>A storefront built for your next great find.</p>
        </div>
        <nav className="flex flex-wrap gap-5" aria-label="Footer navigation">
          <a href="/#shop">Shop</a>
          <a href="/checkout/recovery">Find an order</a>
          <a href="/checkout">Checkout</a>
        </nav>
      </footer>
    </div>
  );
}

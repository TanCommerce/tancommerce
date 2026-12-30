import { ClientOnly } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import type { CatalogProduct } from "tancommerce/catalog";
import { currencyPresentationSchema } from "tancommerce/money";
import type { CurrencyPresentation } from "tancommerce/money";
import { CurrencyPresentationContext } from "./currency-presentation.tsx";
import { CartDrawer } from "./cart-drawer.tsx";
import { NewsletterLink } from "./newsletter-link.tsx";
import { DemoBanner } from "./demo-banner.tsx";
import { useShopperListsEnabled } from "./shopper-list-settings.ts";

export function StoreShell({
  children,
  products,
  taxDisplayMessage = "",
  storeName,
}: {
  children: ReactNode;
  products?: Array<CatalogProduct>;
  taxDisplayMessage?: string;
  storeName?: string;
}) {
  const shopperListsEnabled = useShopperListsEnabled();
  const [currencyPresentation, setCurrencyPresentation] = useState<CurrencyPresentation | null>(
    null,
  );
  const [clientStoreName, setStoreName] = useState("TanCommerce");
  useEffect(() => {
    const controller = new AbortController();
    if (storeName === undefined) {
      const url = new URL("/api/cms/v1/ops/tancommerceGetStoreProfile", window.location.origin);
      url.searchParams.set("input", "{}");
      void fetch(url, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) {
            return;
          }
          const body: unknown = await response.json();
          const parsed = z
            .object({ result: z.object({ name: z.string().min(1).max(120) }) })
            .safeParse(body);
          if (parsed.success && !controller.signal.aborted) {
            setStoreName(parsed.data.result.name);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setStoreName("TanCommerce");
          }
        });
    }
    const currencyUrl = new URL(
      "/api/cms/v1/ops/tancommerceGetCurrencyPresentation",
      window.location.origin,
    );
    currencyUrl.searchParams.set("input", "{}");
    void fetch(currencyUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          return;
        }
        const body: unknown = await response.json();
        const parsed = z.object({ result: currencyPresentationSchema }).safeParse(body);
        if (parsed.success && !controller.signal.aborted) {
          setCurrencyPresentation(parsed.data.result);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCurrencyPresentation(null);
        }
      });
    return () => controller.abort();
  }, [storeName]);
  return (
    <CurrencyPresentationContext.Provider value={currencyPresentation}>
      <div className="storefront mx-auto flex min-h-screen w-full max-w-7xl flex-col px-5 sm:px-8">
        <DemoBanner />
        <header className="flex min-h-16 items-center gap-6 border-b border-border">
          <a className="text-lg font-semibold tracking-tight text-foreground no-underline" href="/">
            {storeName ?? clientStoreName}
          </a>
          <nav
            className="hidden flex-1 items-center gap-6 text-sm text-muted-foreground sm:flex"
            aria-label="Main navigation"
          >
            <a href="/#shop">Shop</a>
            <a href="/collections">Collections</a>
            <a href="/account/orders">Your orders</a>
            <a href="/account/addresses">Your addresses</a>
            {shopperListsEnabled && <a href="/account/lists">Saved products</a>}
            <a href="/checkout/recovery">Find an order</a>
          </nav>
          <div className="ml-auto">
            <ClientOnly fallback={<a href="/checkout">Cart</a>}>
              <CartDrawer products={products ?? []} taxDisplayMessage={taxDisplayMessage} />
            </ClientOnly>
          </div>
        </header>
        <main className="flex-1">
          {taxDisplayMessage ? (
            <p
              role="status"
              className="m-0 border-b border-border py-3 text-sm text-muted-foreground"
            >
              {taxDisplayMessage}
            </p>
          ) : null}
          {children}
        </main>
        <footer className="mt-16 flex flex-wrap justify-between gap-8 border-t border-border py-10 text-sm">
          <div>
            <strong>{storeName ?? clientStoreName}</strong>
            <p>A storefront built for your next great find.</p>
          </div>
          <nav className="flex flex-wrap gap-5" aria-label="Footer navigation">
            <a href="/#shop">Shop</a>
            <a href="/account/orders">Your orders</a>
            <a href="/account/addresses">Your addresses</a>
            {shopperListsEnabled && <a href="/account/lists">Saved products</a>}
            <a href="/checkout/recovery">Find an order</a>
            <a href="/checkout">Checkout</a>
            <NewsletterLink />
          </nav>
        </footer>
      </div>
    </CurrencyPresentationContext.Provider>
  );
}

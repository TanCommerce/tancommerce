import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { formatMoney } from "tancommerce/money";
import "./storefront.css";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card.tsx";
import { CartAction } from "./cart-actions.tsx";
import { StoreShell } from "../store-shell.tsx";
import { ProductImage } from "../product-image.tsx";

const loadCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const { readCatalog } = await import("tancommerce/catalog");
  return readCatalog();
});

export const Route = createFileRoute("/")({
  loader: () => loadCatalog(),
  head: () => ({ meta: [{ title: "Catalog · TanCommerce" }] }),
  component: Catalog,
});

function Catalog() {
  const products = Route.useLoaderData();
  return (
    <StoreShell products={products}>
      <div className="my-8 flex flex-col items-start gap-4 rounded-xl bg-muted px-6 py-12 sm:px-12 sm:py-16">
        <p className="m-0 text-xs font-medium uppercase tracking-widest text-muted-foreground">
          Welcome to the shop
        </p>
        <h1 className="m-0 max-w-2xl text-4xl font-semibold tracking-tight sm:text-6xl">
          Find your
          <br />
          next favorite.
        </h1>
        <p className="m-0 max-w-lg text-muted-foreground">
          Explore our collection and discover something for every day.
        </p>
        <Button className="mt-2" size="lg" render={<a href="#products" />}>
          Shop the collection <span aria-hidden="true">→</span>
        </Button>
      </div>
      <div
        className="flex items-end justify-between gap-4 border-b border-border pb-4"
        id="products"
      >
        <div>
          <p className="m-0 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            Discover
          </p>
          <h2 className="m-0 mt-2 text-2xl font-semibold tracking-tight">Shop the collection</h2>
        </div>
        <span>
          {products.length} {products.length === 1 ? "product" : "products"}
        </span>
      </div>
      {products.length === 0 ? (
        <p>No products are available yet.</p>
      ) : (
        <ul className="my-6 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {products.map((product) => (
            <li key={product.id}>
              <article>
                <Card>
                  <Link
                    to="/products/$productId"
                    params={{ productId: product.id }}
                    aria-label={product.title}
                    className="block"
                  >
                    {product.image ? (
                      <ProductImage
                        className="aspect-square w-full object-cover"
                        src={product.image}
                        alt=""
                        sizes="(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                      />
                    ) : (
                      <div
                        className="grid aspect-square w-full place-items-center bg-muted text-4xl text-muted-foreground"
                        aria-hidden="true"
                      >
                        {product.title.slice(0, 1)}
                      </div>
                    )}
                  </Link>
                  <CardHeader>
                    <CardTitle>
                      <h2>
                        <Link
                          to="/products/$productId"
                          params={{ productId: product.id }}
                          className="text-foreground no-underline hover:underline"
                        >
                          {product.title}
                        </Link>
                      </h2>
                    </CardTitle>
                    {product.description && (
                      <CardDescription>{product.description}</CardDescription>
                    )}
                  </CardHeader>
                  <CardContent>
                    <ul className="m-0 flex list-none flex-col gap-3 p-0">
                      {product.variants.map((variant) => (
                        <li
                          key={variant.id}
                          className="flex flex-wrap items-center gap-2 border-t border-border pt-3"
                        >
                          <strong>{formatMoney(variant.price)}</strong>
                          <span className="text-xs text-muted-foreground">{variant.sku}</span>
                          <Badge variant={variant.inStock ? "secondary" : "outline"}>
                            {variant.inStock ? "In stock" : "Out of stock"}
                          </Badge>
                          {variant.inStock && <CartAction variantId={variant.id} />}
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              </article>
            </li>
          ))}
        </ul>
      )}
    </StoreShell>
  );
}

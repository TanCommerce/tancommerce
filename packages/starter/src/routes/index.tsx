import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { formatMoney } from "tancommerce/money";
import "./storefront.css";
import { Badge } from "../components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card.tsx";
import { CartAction } from "./cart-actions.tsx";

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
    <main className="storefront">
      <header className="storefront-header">
        <h1>Catalog</h1>
      </header>
      {products.length === 0 ? (
        <p>No products are available yet.</p>
      ) : (
        <ul className="storefront-products">
          {products.map((product) => (
            <li key={product.id}>
              <article>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h2>{product.title}</h2>
                    </CardTitle>
                    {product.description && (
                      <CardDescription>{product.description}</CardDescription>
                    )}
                  </CardHeader>
                  <CardContent>
                    <ul className="storefront-variants">
                      {product.variants.map((variant) => (
                        <li key={variant.id}>
                          <strong>{formatMoney(variant.price)}</strong>
                          <span>{variant.sku}</span>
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
    </main>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { readCatalog } from "tancommerce/catalog";
import { formatMoney } from "tancommerce";
import "./storefront.css";
import { CartAction } from "./cart-actions.tsx";

const loadCatalog = createServerFn({ method: "GET" }).handler(() => readCatalog());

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
                <h2>{product.title}</h2>
                {product.description && <p>{product.description}</p>}
                <ul className="storefront-variants">
                  {product.variants.map((variant) => (
                    <li key={variant.id}>
                      <strong>{formatMoney(variant.price)}</strong>
                      <span>{variant.sku}</span>
                      <span>{variant.inStock ? "In stock" : "Out of stock"}</span>
                      {variant.inStock && <CartAction variantId={variant.id} />}
                    </li>
                  ))}
                </ul>
              </article>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

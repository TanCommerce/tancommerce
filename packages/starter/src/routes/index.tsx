import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { formatMoney } from "tancommerce/money";
import heroImage from "../assets/ceramics-hero.jpg";
import mugImage from "../assets/stoneware-mug.jpg";
import { CartAction } from "./cart-actions.tsx";
import { CartDrawer } from "../cart-drawer.tsx";
import { ProductImage } from "../product-image.tsx";
import "./storefront.css";

const loadCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const { readCatalog } = await import("tancommerce/catalog");
  return readCatalog();
});

export const Route = createFileRoute("/")({
  loader: () => loadCatalog(),
  head: () => ({ meta: [{ title: "Ceramic Studio · TanCommerce" }] }),
  component: Catalog,
});

function Catalog() {
  const products = Route.useLoaderData();
  return (
    <div className="storefront shop-page">
      <a className="shop-skip" href="#shop">
        Skip to products
      </a>
      <header className="shop-header">
        <a className="shop-brand" href="/">
          Ceramic Studio<span>.</span>
        </a>
        <nav aria-label="Store navigation">
          <a href="#shop">Shop</a>
          <a href="#about">About</a>
          <ClientOnly fallback={<a href="/checkout">Cart</a>}>
            <CartDrawer products={products} />
          </ClientOnly>
        </nav>
      </header>
      <main>
        <section className="shop-hero" aria-labelledby="hero-title">
          <img src={heroImage} alt="" fetchPriority="high" />
          <div className="shop-hero-content">
            <p className="shop-eyebrow">MADE FOR EVERYDAY MOMENTS</p>
            <h1 id="hero-title">
              A little beauty
              <br />
              in the everyday.
            </h1>
            <p>Thoughtfully chosen pieces for slower mornings and moments worth savoring.</p>
            <a className="shop-primary" href="#shop">
              Explore the collection <span aria-hidden="true">→</span>
            </a>
          </div>
        </section>
        <section className="shop-collection" id="shop">
          <div className="shop-section-heading">
            <div>
              <p className="shop-eyebrow">THE COLLECTION</p>
              <h2>Objects for everyday living.</h2>
            </div>
            <p>Simple forms, made to be enjoyed.</p>
          </div>
          {products.length === 0 ? (
            <div className="shop-empty">
              <h3>The shelves are waiting.</h3>
              <p>Products will appear here once they are published.</p>
            </div>
          ) : (
            <ul className="shop-products">
              {products.map((product) => (
                <li key={product.id}>
                  <article className="shop-product">
                    <Link
                      to="/products/$productId"
                      params={{ productId: product.id }}
                      aria-label={product.title}
                    >
                      {product.image ? (
                        <ProductImage
                          className="shop-product-image"
                          src={product.image}
                          alt=""
                          sizes="(min-width: 700px) 50vw, 100vw"
                        />
                      ) : product.id === "demo-stoneware-mug" ? (
                        <img className="shop-product-image" src={mugImage} alt="" loading="lazy" />
                      ) : null}
                    </Link>
                    <div className="shop-product-heading">
                      <h3>
                        <Link to="/products/$productId" params={{ productId: product.id }}>
                          {product.title}
                        </Link>
                      </h3>
                      {product.description && <p>{product.description}</p>}
                    </div>
                    <ul className="shop-variants">
                      {product.variants.map((variant) => (
                        <li key={variant.id}>
                          <div className="shop-variant-detail">
                            <span>{variant.sku}</span>
                            <strong>{formatMoney(variant.price)}</strong>
                          </div>
                          <div className="shop-variant-action">
                            <span className="shop-stock">
                              {variant.inStock ? "In stock" : "Out of stock"}
                            </span>
                            {variant.inStock && <CartAction variantId={variant.id} />}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </article>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="shop-about" id="about">
          <div>
            <p className="shop-eyebrow">THE LITTLE THINGS</p>
            <h2>
              Made for the moments
              <br />
              you make your own.
            </h2>
          </div>
          <p>
            A good day can begin with a favorite mug. Explore the collection and find a little more
            beauty in your daily rituals.
          </p>
        </section>
      </main>
      <footer className="shop-footer">
        <a className="shop-brand" href="/">
          Ceramic Studio<span>.</span>
        </a>
        <p>A TanCommerce starter storefront.</p>
        <a href="#shop">Back to the collection ↑</a>
      </footer>
    </div>
  );
}

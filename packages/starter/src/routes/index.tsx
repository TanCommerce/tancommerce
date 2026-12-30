import { NewsletterLink } from "../newsletter-link.tsx";
import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import heroImage from "../assets/ceramics-hero.jpg";
import mugImage from "../assets/stoneware-mug.jpg";
import { CartAction } from "./cart-actions.tsx";
import { CartDrawer } from "../cart-drawer.tsx";
import { loadCatalogTaxPricePresentation } from "../catalog-tax-display.server.ts";
import { ProductImage, productDisplayImage } from "../product-image.tsx";
import { DemoBanner } from "../demo-banner.tsx";
import { CatalogSearch } from "../catalog-search.tsx";
import { parseCatalogSearch } from "../catalog-taxonomy-state.ts";
import { CatalogPagination, CatalogReset } from "../catalog-pagination.tsx";
import { ExternalProductAction } from "../external-product-action.tsx";
import { SalePrice } from "../sale-price.tsx";
import { GroupedProductOptions } from "../grouped-product-options.tsx";
import { TaxDisplayNotice } from "../tax-display.tsx";
import { ProductRatingSummary } from "../product-rating-summary.tsx";
import { catalogSearchSchema, readCatalogView, stockLabel } from "../catalog-view.ts";
import { loadPublicStoreName } from "../store-profile.server.ts";
import { loadQuantityGuidance } from "../quantity-guidance.server.ts";
import {
  quantityGuidanceFor,
  quantityGuidanceLines,
  quantityGuidanceVariantIds,
} from "../quantity-guidance.ts";
import { catalogSocialPreview } from "../catalog-social-preview.ts";
import { taxonomyPageLinks } from "../catalog-taxonomy-page.ts";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty.tsx";
import "./storefront.css";

const loadCatalog = createServerFn({ method: "GET" })
  .validator(catalogSearchSchema)
  .handler(async ({ data }) => {
    const api = await import("tancommerce/catalog");
    const pageSize = await api.loadStoreCatalogPageSize();
    const { storefrontBundlesEnabled } = await import("../bundle-storefront.server.ts");
    const view = await readCatalogView(api, data, pageSize, false, storefrontBundlesEnabled());
    const request = getRequest();
    const [presentation, storeName, quantityGuidance] = await Promise.all([
      loadCatalogTaxPricePresentation(request, view.catalog),
      loadPublicStoreName(request),
      loadQuantityGuidance(request, quantityGuidanceVariantIds(view.products)),
    ]);
    const socialPreview = catalogSocialPreview({
      requestUrl: request.url,
      configuredOrigin: process.env.TANCOMMERCE_SITE_ORIGIN,
      storeName,
      storeDescription: `Browse the ${storeName} product catalog.`,
      image: heroImage,
      search: data,
      categories: view.categories,
      tags: view.tags,
    });
    const presented = new Map<string, (typeof presentation.products)[number]>();
    for (const product of presentation.products) {
      presented.set(product.id, product);
      for (const child of product.groupedChildren ?? []) {
        presented.set(child.id, {
          ...product,
          ...child,
          groupedChildren: undefined,
        });
      }
    }
    return {
      ...view,
      dateOrderingAvailable: api.catalogSortVersion === 1,
      relevanceAvailable: api.catalogRelevanceVersion === 1,
      popularityOrderingAvailable: api.catalogPopularityVersion === 1,
      catalog: presentation.products,
      quantityGuidance,
      products: view.products.map((product) => presented.get(product.id) ?? product),
      priceDisplaySuffix: presentation.priceDisplaySuffix,
      taxDisplayUnavailable: presentation.taxDisplayUnavailable,
      taxDisplayMessage: presentation.taxDisplayMessage,
      socialPreview,
      storeName,
    };
  });
export const Route = createFileRoute("/")({
  validateSearch: catalogSearchSchema,
  loaderDeps: ({ search }) => ({
    q: search.q,
    currency: search.currency,
    minPrice: search.minPrice,
    maxPrice: search.maxPrice,
    availability: search.availability,
    rating: search.rating,
    categoryIds: search.categoryIds,
    tagIds: search.tagIds,
    attributeTermIds: search.attributeTermIds,
    category: search.category,
    tag: search.tag,
    page: search.page,
    order: search.order,
  }),
  loader: ({ deps }) => loadCatalog({ data: deps }),
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData?.socialPreview.title ?? "TanCommerce" },
      ...(loaderData?.socialPreview.meta ?? []),
    ],
  }),
  component: Catalog,
});

function Catalog() {
  const navigate = Route.useNavigate();
  const {
    catalog,
    quantityGuidance,
    products,
    categories,
    tags,
    attributes,
    attributesAvailable,
    tagsAvailable,
    filtersAvailable,
    stockMultiSelectAvailable,
    multiSelectAvailable,
    pagination,
    dateOrderingAvailable,
    relevanceAvailable,
    popularityOrderingAvailable,
    storeName,
    unavailable,
    priceDisplaySuffix,
    taxDisplayMessage,
  } = Route.useLoaderData();
  const {
    q,
    category,
    tag,
    categoryIds,
    tagIds,
    attributeTermIds,
    page: requestedPage,
    order: requestedOrder,
    currency,
    minPrice,
    maxPrice,
    availability,
    rating,
  } = Route.useSearch();
  const filters = { currency, minPrice, maxPrice, availability, rating };
  const page = requestedPage ?? 1;
  const order = requestedOrder ?? "menu-order";
  let emptyTitle = "The shelves are waiting.";
  let emptyDescription = "Products will appear here once they are published.";
  if (unavailable) {
    emptyTitle = "This browsing option is unavailable.";
    emptyDescription = "Return to the first page to browse products.";
  } else if (pagination && pagination.total > 0 && page > pagination.pageCount) {
    emptyTitle = "No products on this page.";
    emptyDescription = "Return to the first page to see products.";
  } else if (
    q.trim() ||
    category ||
    tag ||
    categoryIds?.length ||
    tagIds?.length ||
    attributeTermIds?.length ||
    minPrice ||
    maxPrice ||
    availability ||
    rating
  ) {
    emptyTitle = "No products found.";
    emptyDescription = "Try another search, category or tag to see more products.";
  }
  return (
    <div className="storefront shop-page">
      <a className="shop-skip" href="#shop">
        Skip to products
      </a>
      <DemoBanner />
      <header className="shop-header">
        <a className="shop-brand" href="/">
          {storeName}
          <span aria-hidden="true">.</span>
        </a>
        <nav aria-label="Store navigation">
          <a href="#shop">Shop</a>
          <a href="#about">About</a>
          <a href="/account/orders">Orders</a>
          <ClientOnly fallback={<a href="/checkout">Cart</a>}>
            <CartDrawer products={catalog} taxDisplayMessage={taxDisplayMessage} />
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
            <Button size="lg" className="mt-4" render={<a href="#shop" />}>
              Explore the collection <span aria-hidden="true">→</span>
            </Button>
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
          <nav aria-label="Browse collections" className="mb-6 flex flex-wrap gap-4">
            {(["category", "tag"] as const).flatMap((kind) => {
              const entries = kind === "category" ? categories : tags;
              return taxonomyPageLinks(kind, entries).map((entry) => (
                <a key={kind + entry.id} href={entry.path}>
                  {entry.name}
                </a>
              ));
            })}
          </nav>
          <CatalogSearch
            onSearch={(query) => {
              const search = catalogSearchSchema.parse(parseCatalogSearch(`?${query}`));
              void navigate({ to: "/", search, hash: "shop" });
            }}
            search={q}
            category={category}
            categories={categories}
            tag={tag}
            tags={tagsAvailable ? tags : undefined}
            order={order}
            orderingAvailable={pagination !== null}
            dateOrderingAvailable={dateOrderingAvailable}
            relevanceAvailable={relevanceAvailable}
            popularityOrderingAvailable={popularityOrderingAvailable}
            filters={filters}
            filtersAvailable={filtersAvailable}
            stockMultiSelectAvailable={stockMultiSelectAvailable}
            multiSelectAvailable={multiSelectAvailable}
            categoryIds={categoryIds}
            tagIds={tagIds}
            attributeTermIds={attributeTermIds}
            attributes={attributesAvailable ? attributes : undefined}
          />
          <TaxDisplayNotice message={taxDisplayMessage} />
          {products.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  <h3>{emptyTitle}</h3>
                </EmptyTitle>
                <EmptyDescription>{emptyDescription}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="shop-products">
              {products.map((product) => (
                <li key={product.id}>
                  <article className="shop-product">
                    <Card>
                      <Link
                        to="/products/$productId"
                        params={{ productId: product.id }}
                        aria-label={product.title}
                      >
                        {productDisplayImage(product) ? (
                          <ProductImage
                            className="shop-product-image"
                            src={productDisplayImage(product) || ""}
                            alt=""
                            sizes="(min-width: 700px) 50vw, 100vw"
                          />
                        ) : product.id === "demo-stoneware-mug" ? (
                          <img
                            className="shop-product-image"
                            src={mugImage}
                            alt=""
                            loading="lazy"
                          />
                        ) : null}
                      </Link>
                      <CardHeader>
                        <CardTitle>
                          <h3>
                            <Link to="/products/$productId" params={{ productId: product.id }}>
                              {product.title}
                            </Link>
                          </h3>
                        </CardTitle>
                        {(product.shortDescription || product.description) && (
                          <CardDescription>
                            {product.shortDescription || product.description}
                          </CardDescription>
                        )}
                      </CardHeader>
                      <CardContent>
                        <ProductRatingSummary summary={product.ratingSummary} />
                        <ExternalProductAction
                          product={product}
                          priceDisplaySuffix={priceDisplaySuffix}
                        />
                        {product.groupedChildren && (
                          <GroupedProductOptions
                            product={product}
                            priceDisplaySuffix={priceDisplaySuffix}
                            quantityGuidance={quantityGuidance}
                          />
                        )}
                        {(product.productType as string | undefined) === "bundle" && (
                          <Link to="/products/$productId" params={{ productId: product.id }}>
                            Configure bundle
                          </Link>
                        )}
                        {(product.productType as string | undefined) !== "bundle" && (
                          <ul className="shop-variants">
                            {product.variants.map((variant) => (
                              <li key={variant.id}>
                                <div className="shop-variant-detail">
                                  <span>{variant.sku}</span>
                                  <strong>
                                    <SalePrice
                                      price={variant.price}
                                      regularPrice={variant.regularPrice}
                                      suffix={priceDisplaySuffix}
                                      taxSuffix={variant.taxPriceSuffix}
                                    />
                                  </strong>
                                </div>
                                {quantityGuidanceLines(
                                  quantityGuidanceFor(quantityGuidance, variant.id),
                                ).map((line) => (
                                  <p key={line} className="text-sm text-muted-foreground">
                                    {line}
                                  </p>
                                ))}
                                <div className="shop-variant-action">
                                  <Badge variant={variant.inStock ? "secondary" : "outline"}>
                                    {stockLabel(variant)}
                                  </Badge>
                                  {variant.inStock && <CartAction variantId={variant.id} />}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </CardContent>
                    </Card>
                  </article>
                </li>
              ))}
            </ul>
          )}
          {unavailable && <CatalogReset q={q} category={category} tag={tagsAvailable ? tag : ""} />}
          {pagination && pagination.total > 0 && (pagination.pageCount > 1 || page > 1) && (
            <CatalogPagination
              page={page}
              pageCount={pagination.pageCount}
              q={q}
              category={category}
              tag={tag}
              order={order}
              filters={filters}
              categoryIds={categoryIds}
              tagIds={tagIds}
              attributeTermIds={attributeTermIds}
            />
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
          {storeName}
          <span aria-hidden="true">.</span>
        </a>
        <p>A TanCommerce starter storefront.</p>
        <NewsletterLink />
        <a href="#shop">Back to the collection ↑</a>
      </footer>
    </div>
  );
}

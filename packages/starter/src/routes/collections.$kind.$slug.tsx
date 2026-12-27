import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { catalogSocialPreview } from "../catalog-social-preview.ts";
import { resolveTaxonomyPage, taxonomyPagePath } from "../catalog-taxonomy-page.ts";
import { readCatalogView } from "../catalog-view.ts";
import { loadCatalogTaxPricePresentation } from "../catalog-tax-display.server.ts";
import { ExternalProductAction } from "../external-product-action.tsx";
import { ProductImage, productDisplayImage } from "../product-image.tsx";
import { SalePrice } from "../sale-price.tsx";
import { loadPublicStoreName } from "../store-profile.server.ts";
import { StoreShell } from "../store-shell.tsx";

const loadTaxonomy = createServerFn({ method: "GET" })
  .validator(
    z.strictObject({
      kind: z.enum(["category", "tag"]),
      slug: z.string().min(1).max(200),
      page: z.int().positive().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const api = await import("tancommerce/catalog");
    const values =
      data.kind === "category" ? await api.readCatalogCategories() : await api.readCatalogTags();
    const taxonomy = resolveTaxonomyPage(values, data.slug);
    const canonicalPath = taxonomyPagePath(data.kind, data.slug);
    if (!taxonomy || !canonicalPath) {
      return null;
    }
    const view = await readCatalogView(
      api,
      {
        q: "",
        category: data.kind === "category" ? taxonomy.id : "",
        tag: data.kind === "tag" ? taxonomy.id : "",
        page: data.page,
      },
      await api.loadStoreCatalogPageSize(),
    );
    if (view.unavailable || (data.page && data.page > (view.pagination?.pageCount ?? 1))) {
      return null;
    }
    const request = getRequest();
    const [presentation, storeName] = await Promise.all([
      loadCatalogTaxPricePresentation(request, view.products),
      loadPublicStoreName(request),
    ]);
    const socialPreview = catalogSocialPreview({
      requestUrl: request.url,
      configuredOrigin: process.env.TANCOMMERCE_SITE_ORIGIN,
      canonicalPath,
      storeName,
      storeDescription: `Browse the ${storeName} product catalog.`,
      search: data.kind === "category" ? { category: taxonomy.id } : { tag: taxonomy.id },
      categories: data.kind === "category" ? [taxonomy] : [],
      tags: data.kind === "tag" ? [taxonomy] : [],
    });
    return {
      taxonomy,
      canonicalPath,
      socialPreview,
      storeName,
      products: presentation.products,
      priceDisplaySuffix: presentation.priceDisplaySuffix,
      taxDisplayMessage: presentation.taxDisplayMessage,
      page: data.page ?? 1,
      pageCount: view.pagination?.pageCount ?? 1,
    };
  });

export const Route = createFileRoute("/collections/$kind/$slug")({
  validateSearch: z.object({ page: z.coerce.number().int().positive().optional() }),
  loaderDeps: ({ search }) => ({ page: search.page }),
  loader: async ({ params, deps }) => {
    const kind = z.enum(["category", "tag"]).safeParse(params.kind);
    const result = kind.success
      ? await loadTaxonomy({ data: { kind: kind.data, slug: params.slug, page: deps.page } })
      : null;
    if (!result) {
      // oxlint-disable-next-line typescript/only-throw-error -- Router uses this signal for 404s.
      throw notFound();
    }
    return result;
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData?.socialPreview.title ?? "Collection" },
      ...(loaderData?.socialPreview.meta ?? []),
    ],
  }),
  component: TaxonomyPage,
});

function TaxonomyPage() {
  const {
    taxonomy,
    storeName,
    canonicalPath,
    products,
    priceDisplaySuffix,
    taxDisplayMessage,
    page,
    pageCount,
  } = Route.useLoaderData();
  return (
    <StoreShell products={products} taxDisplayMessage={taxDisplayMessage} storeName={storeName}>
      <section className="py-10">
        <a href="/#shop">All products</a>
        <h1 className="my-6 text-3xl font-semibold">{taxonomy.name}</h1>
        {products.length ? (
          <ul className="grid list-none gap-6 p-0 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((product) => (
              <li key={product.id}>
                <a href={`/products/${encodeURIComponent(product.id)}`}>
                  {productDisplayImage(product) ? (
                    <ProductImage src={productDisplayImage(product) || ""} alt={product.title} />
                  ) : null}
                  <h2>{product.title}</h2>
                </a>
                <ExternalProductAction product={product} priceDisplaySuffix={priceDisplaySuffix} />
                {product.variants.map((variant) => (
                  <div key={variant.id}>
                    <SalePrice
                      price={variant.price}
                      regularPrice={variant.regularPrice}
                      suffix={priceDisplaySuffix}
                      taxSuffix={variant.taxPriceSuffix}
                    />
                  </div>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <p>No products found.</p>
        )}
        <nav aria-label="Collection pages" className="mt-8 flex gap-4">
          {page > 1 ? <a href={`${canonicalPath}?page=${page - 1}`}>Previous</a> : null}
          {page < pageCount ? <a href={`${canonicalPath}?page=${page + 1}`}>Next</a> : null}
        </nav>
      </section>
    </StoreShell>
  );
}

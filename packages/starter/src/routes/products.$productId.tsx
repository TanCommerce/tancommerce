import { isProductGalleryMeta, ProductGalleryMeta } from "../product-gallery-meta.tsx";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { editableBundleSelection } from "../bundle-storefront.ts";
import { z } from "zod";
import { useState } from "react";
import { Badge } from "../components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card.tsx";
import { CartAction } from "./cart-actions.tsx";
import { ProductBundleAction } from "../product-bundle-action.tsx";
import { StoreShell } from "../store-shell.tsx";
import { useShopperListsEnabled } from "../shopper-list-settings.ts";
import { ProductImage, productDisplayImage } from "../product-image.tsx";
import { ExternalProductAction } from "../external-product-action.tsx";
import { GroupedProductOptions } from "../grouped-product-options.tsx";
import { ProductRatingSummary } from "../product-rating-summary.tsx";
import { ProductReviews } from "../product-reviews.tsx";
import { stockLabel } from "../catalog-view.ts";
import { SalePrice } from "../sale-price.tsx";
import { loadCatalogTaxPricePresentation } from "../catalog-tax-display.server.ts";
import type { CompatibleCatalogApi } from "../catalog-api.ts";
import { StockNotificationSignup } from "../stock-notification-signup.tsx";
import { productSocialPreview } from "../product-social-preview.ts";
import { LinkedProducts } from "../linked-products.tsx";
import { loadQuantityGuidance } from "../quantity-guidance.server.ts";
import {
  quantityGuidanceFor,
  quantityGuidanceLines,
  quantityGuidanceVariantIds,
} from "../quantity-guidance.ts";
import { VariationSelection } from "../variation-selection.tsx";
import { ProductDescriptiveAttributes } from "../product-descriptive-attributes.tsx";
import { VariationGallery } from "../variation-gallery.tsx";
import "./storefront.css";

const loadProductReviews = createServerFn({ method: "GET" })
  .validator(
    z.strictObject({
      productId: z.string().trim().min(1).max(200),
      page: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    }),
  )
  .handler(async ({ data }) => {
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    return (
      api.readCatalogProductReviews?.(data.productId, { page: data.page, pageSize: 10 }) ?? null
    );
  });

const loadProduct = createServerFn({ method: "GET" })
  .validator(z.object({ id: z.string(), editBundle: z.string().min(1).max(200).optional() }))
  .handler(async ({ data }) => {
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    const { storefrontBundlesEnabled, loadStorefrontBundle } =
      await import("../bundle-storefront.server.ts");
    const product =
      typeof api.readCatalogProduct === "function"
        ? await api.readCatalogProduct(data.id, { includeBundles: storefrontBundlesEnabled() })
        : (await api.readCatalog()).find((entry) => entry.id === data.id);
    if (!product) {
      return null;
    }
    const request = getRequest();
    let bundleEdit: ReturnType<typeof editableBundleSelection> = null;
    if (data.editBundle) {
      setResponseHeader("cache-control", "private, no-store");
      const { cmsCheckoutRequest } = await import("../checkout-host.ts");
      const response = await cmsCheckoutRequest(request, "tancommerceGetCart", {});
      if (response.ok) {
        bundleEdit = editableBundleSelection(await response.json(), product.id, data.editBundle);
      }
    }
    const presentation = await loadCatalogTaxPricePresentation(request, [product]);
    const reviews =
      product.reviewsEnabled === false
        ? null
        : ((await api.readCatalogProductReviews?.(data.id, { page: 1, pageSize: 10 })) ?? null);
    const { loadProductAddOns } = await import("../product-add-ons.server.ts");
    const addOnGroups = await loadProductAddOns(request, product.id);
    const { hasStorefrontStockNotifications } = await import("../checkout-server.ts");
    const [links, related, variationOptions, quantityGuidance, descriptiveAttributes] =
      await Promise.all([
        api.readCatalogProductLinks?.(product.id).catch(() => null),
        api.readCatalogRelatedProducts?.(product.id, 4).catch(() => []),
        product.productType === "variable" ? api.readCatalogVariationOptions?.(product.id) : [],
        loadQuantityGuidance(request, quantityGuidanceVariantIds([product])),
        api.readCatalogProductDescriptiveAttributes?.(product.id),
      ]);
    const defaultTerms =
      variationOptions?.length && api.readCatalogDefaultVariationTerms
        ? await api.readCatalogDefaultVariationTerms(product.id)
        : [];
    const defaultVariant =
      defaultTerms.length && defaultTerms.length === variationOptions?.length
        ? ((await api.resolveCatalogVariation?.(product.id, defaultTerms)) ?? null)
        : null;
    return {
      product: presentation.products[0] ?? product,
      bundleEdit,
      editingBundle: Boolean(data.editBundle),
      variationOptions: variationOptions ?? [],
      descriptiveAttributes: descriptiveAttributes ?? [],
      defaultTerms,
      defaultVariantId: defaultVariant?.id ?? null,
      quantityGuidance,
      addOnGroups,
      bundle:
        (product.productType as string | undefined) === "bundle"
          ? await loadStorefrontBundle(product.id)
          : null,
      socialPreview: productSocialPreview(
        presentation.products[0] ?? product,
        request.url,
        process.env.TANCOMMERCE_SITE_ORIGIN,
        !presentation.taxDisplayUnavailable,
      ),
      upsells: links?.upsells.map(({ id, title }) => ({ id, title })) ?? [],
      related: related?.map(({ id, title }) => ({ id, title })) ?? [],
      priceDisplaySuffix: presentation.priceDisplaySuffix,
      taxDisplayMessage: presentation.taxDisplayMessage,
      reviews: reviews?.reviewsEnabled === false ? null : reviews,
      stockNotificationsEnabled: hasStorefrontStockNotifications(),
    };
  });

export const Route = createFileRoute("/products/$productId")({
  validateSearch: z.object({ editBundle: z.string().min(1).max(200).optional().catch(undefined) }),
  loaderDeps: ({ search }) => ({ editBundle: search.editBundle }),
  loader: async ({ params, deps }) => {
    const product = await loadProduct({
      data: { id: params.productId, editBundle: deps.editBundle },
    });
    if (!product) {
      // oxlint-disable-next-line typescript/only-throw-error -- Router uses this signal for 404s.
      throw notFound();
    }
    return product;
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: `${loaderData?.product.title ?? "Product"} · TanCommerce` },
      ...(loaderData?.socialPreview ?? []).filter((tag) => !isProductGalleryMeta(tag)),
    ],
  }),
  component: ProductDetail,
});

function ProductDetail() {
  const shopperListsEnabled = useShopperListsEnabled();
  const {
    product,
    variationOptions = [],
    descriptiveAttributes = [],
    defaultTerms = [],
    defaultVariantId = null,
    upsells,
    related,
    priceDisplaySuffix,
    taxDisplayMessage,
    reviews,
    stockNotificationsEnabled,
    quantityGuidance,
    addOnGroups,
    bundle,
    bundleEdit,
    editingBundle,
    socialPreview,
  } = Route.useLoaderData();
  const [selection, setSelection] = useState<{
    productId: string;
    variantId: string | null;
  } | null>(null);
  const selectedId = selection?.productId === product.id ? selection.variantId : defaultVariantId;
  const selectedVariant = product.variants.find(({ id }) => id === selectedId);
  const loadReviews = useServerFn(loadProductReviews);
  return (
    <StoreShell products={[product]} taxDisplayMessage={taxDisplayMessage}>
      <ProductGalleryMeta tags={socialPreview ?? []} />
      <div className="py-10">
        <div className="grid gap-8 md:grid-cols-2 md:gap-12">
          {selectedVariant && (selectedVariant.image || selectedVariant.galleryImages?.length) ? (
            <VariationGallery
              key={selectedVariant.id}
              title={product.title + " · " + selectedVariant.sku}
              image={selectedVariant.image}
              galleryImages={selectedVariant.galleryImages}
              fallbackImage={productDisplayImage(product)}
            />
          ) : productDisplayImage(product) ? (
            <ProductImage
              className="aspect-square w-full rounded-xl object-cover"
              src={productDisplayImage(product) || ""}
              alt={product.title}
              width={800}
              sizes="(min-width: 768px) 50vw, 100vw"
              priority
            />
          ) : (
            <div
              className="grid aspect-square w-full place-items-center rounded-xl bg-muted text-4xl text-muted-foreground"
              aria-hidden="true"
            >
              {product.title.slice(0, 1)}
            </div>
          )}
          <section className="flex flex-col gap-5">
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-muted-foreground">TanCommerce collection</p>
              <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">
                {product.title}
              </h1>
              <ProductRatingSummary summary={product.ratingSummary} />
              {shopperListsEnabled && (
                <a href={"/account/lists?product=" + encodeURIComponent(product.id)}>
                  Save to a list
                </a>
              )}
              {(product.shortDescription || product.description) && (
                <p className="m-0 text-muted-foreground">
                  {product.shortDescription || product.description}
                </p>
              )}
            </div>
            {product.shortDescription && product.description && (
              <section aria-label="Product description">
                <h2>Description</h2>
                <p className="whitespace-pre-wrap">{product.description}</p>
              </section>
            )}
            <ExternalProductAction product={product} priceDisplaySuffix={priceDisplaySuffix} />
            {product.groupedChildren && (
              <GroupedProductOptions
                product={product}
                priceDisplaySuffix={priceDisplaySuffix}
                quantityGuidance={quantityGuidance}
              />
            )}
            <ProductDescriptiveAttributes attributes={descriptiveAttributes} />
            {variationOptions.length > 0 && (
              <VariationSelection
                key={product.id}
                productId={product.id}
                attributes={variationOptions}
                defaultTerms={defaultTerms}
                onResolved={(variantId) => setSelection({ productId: product.id, variantId })}
              />
            )}
            {(product.productType as string | undefined) === "bundle" &&
              (bundle && (!editingBundle || (bundleEdit && bundle.cartEditing)) ? (
                <ProductBundleAction bundle={bundle} edit={bundleEdit ?? undefined} />
              ) : (
                <p role="status">Bundle options are unavailable.</p>
              ))}
            {(product.productType as string | undefined) !== "bundle" &&
              product.variants.map((variant) => (
                <Card key={variant.id}>
                  <CardHeader>
                    <CardTitle>
                      <SalePrice
                        price={variant.price}
                        regularPrice={variant.regularPrice}
                        suffix={priceDisplaySuffix}
                        taxSuffix={variant.taxPriceSuffix}
                      />
                    </CardTitle>
                    <CardDescription>{variant.sku}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col items-start gap-4">
                    {(variant.image || variant.galleryImages?.length) && (
                      <VariationGallery
                        title={product.title + " · " + variant.sku}
                        image={variant.image}
                        galleryImages={variant.galleryImages}
                        fallbackImage={productDisplayImage(product)}
                      />
                    )}
                    <Badge variant={variant.inStock ? "secondary" : "outline"}>
                      {stockLabel(variant, { showBackorderStatus: true })}
                    </Badge>
                    {quantityGuidanceLines(quantityGuidanceFor(quantityGuidance, variant.id)).map(
                      (line) => (
                        <p key={line} className="text-sm text-muted-foreground">
                          {line}
                        </p>
                      ),
                    )}
                    {variant.inStock && addOnGroups !== null && (
                      <CartAction
                        variantId={variant.id}
                        productId={product.id}
                        showQuantity
                        addOnGroups={addOnGroups}
                      />
                    )}
                    {variant.inStock && addOnGroups === null && (
                      <p role="status">Product options are unavailable. Please try again.</p>
                    )}
                    {!variant.inStock && (
                      <StockNotificationSignup
                        variantId={variant.id}
                        enabled={stockNotificationsEnabled}
                      />
                    )}
                  </CardContent>
                </Card>
              ))}
          </section>
        </div>
        <div className="pt-8">
          <LinkedProducts title="You might also like" products={upsells} />
        </div>
        <LinkedProducts title="Related products" products={related} />
        {reviews && (
          <ProductReviews
            productId={product.id}
            initialPage={reviews}
            loadPage={async (page) => {
              const result = await loadReviews({ data: { productId: product.id, page } });
              if (!result) {
                throw new Error("The installed catalog does not support product reviews.");
              }
              return result;
            }}
          />
        )}
      </div>
    </StoreShell>
  );
}

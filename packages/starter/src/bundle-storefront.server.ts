import { loadProductBundle } from "@tancommerce/product-bundles";
import { readCatalogProduct, readCatalogVariationOptions } from "tancommerce/catalog";
import type { StorefrontBundle } from "./bundle-storefront.ts";

export function storefrontBundlesEnabled() {
  return process.env.TANCOMMERCE_PRODUCT_BUNDLES === "true";
}

export async function loadStorefrontBundle(productId: string): Promise<StorefrontBundle | null> {
  if (!storefrontBundlesEnabled()) {
    return null;
  }
  try {
    const bundle = await loadProductBundle(productId);
    const components: StorefrontBundle["components"] = [];
    for (const component of bundle.components.filter(({ visible }) => visible)) {
      const product = await readCatalogProduct(component.productId);
      if (!product || (product.productType !== "simple" && product.productType !== "variable")) {
        return null;
      }
      const variants = product.variants
        .filter(
          ({ id, inStock }) =>
            inStock && (!component.variantIds || component.variantIds.includes(id)),
        )
        .map(({ id, sku }) => ({ id, sku }));
      if (!variants.length) {
        return null;
      }
      const attributes =
        product.productType === "variable" ? await readCatalogVariationOptions(product.id) : [];
      components.push({
        key: component.key,
        title: product.title,
        min: component.min,
        max: component.max,
        defaultQuantity: component.defaultQuantity,
        variants,
        ...(attributes.length ? { variable: { productId: product.id, attributes } } : null),
      });
    }
    return { productId, layout: bundle.layout, cartEditing: bundle.cartEditing, components };
  } catch {
    return null;
  }
}

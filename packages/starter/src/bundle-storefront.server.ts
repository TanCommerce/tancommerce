import { loadProductBundle } from "@tancommerce/product-bundles";
import { readCatalogProduct } from "tancommerce/catalog";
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
      components.push({
        key: component.key,
        title: product.title,
        min: component.min,
        max: component.max,
        defaultQuantity: component.defaultQuantity,
        variants,
      });
    }
    return { productId, components };
  } catch {
    return null;
  }
}

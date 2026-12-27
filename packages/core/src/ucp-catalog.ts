import type { CatalogProduct } from "./catalog.ts";
import type { Money } from "./money.ts";

/**
 * Project an already-authorized storefront product into the supported UCP
 * catalog shape. This does not publish a protocol endpoint or authorize access.
 */
export function projectUcpCatalogProduct(
  product: CatalogProduct,
  variantTitles: Readonly<Record<string, string>> = {},
) {
  if (product.external || product.groupedChildren) {
    return { status: "unsupported", reason: "product_type" } as const;
  }
  if (!product.id || !product.title.trim() || !product.variants.length) {
    return { status: "unsupported", reason: "incomplete_product" } as const;
  }
  const titleFor = (id: string) => {
    const title = Object.hasOwn(variantTitles, id) ? variantTitles[id] : undefined;
    return typeof title === "string" ? title.trim() : "";
  };
  const currency = product.variants[0]?.price.currency;
  const seen = new Set<string>();
  const validPrice = (price: Money) =>
    /^[A-Z]{3}$/.test(price.currency) &&
    Number.isSafeInteger(price.amount) &&
    price.amount >= 0 &&
    price.currency === currency;
  for (const variant of product.variants) {
    if (!variant.id || seen.has(variant.id) || !validPrice(variant.price)) {
      return { status: "unsupported", reason: "invalid_variants" } as const;
    }
    if (product.variants.length > 1 && !titleFor(variant.id)) {
      return { status: "unsupported", reason: "variant_titles_required" } as const;
    }
    seen.add(variant.id);
  }
  const prices = product.variants.map((variant) => variant.price);
  const min = prices.reduce((a, b) => (a.amount <= b.amount ? a : b));
  const max = prices.reduce((a, b) => (a.amount >= b.amount ? a : b));
  const description = { plain: product.description };
  return {
    status: "projected",
    product: {
      id: product.id,
      title: product.title,
      description,
      price_range: {
        min: { currency: min.currency, amount: min.amount },
        max: { currency: max.currency, amount: max.amount },
      },
      variants: product.variants.map((variant) => ({
        id: variant.id,
        title: titleFor(variant.id) || product.title,
        description,
        price: { currency: variant.price.currency, amount: variant.price.amount },
        availability: { available: variant.inStock },
        ...(variant.sku ? { sku: variant.sku } : null),
      })),
    },
  } as const;
}

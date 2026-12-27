import { currencyScale } from "./currency-scale.ts";
import type { CatalogProduct } from "tancommerce/catalog";

type SocialMeta = { property: string; content: string } | { name: string; content: string };

function property(name: string, content: string): SocialMeta {
  return { property: name, content };
}

function webUrl(value: string, base?: string): URL | undefined {
  const url = URL.parse(value, base);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url
    : undefined;
}

function priceAmount({ amount, currency }: CatalogProduct["variants"][number]["price"]) {
  const digits = currencyScale(currency);
  const minor = BigInt(amount);
  const scale = 10n ** BigInt(digits);
  const whole = String(minor / scale);
  return digits === 0 ? whole : whole + "." + String(minor % scale).padStart(digits, "0");
}

/** Build public product metadata for the starter's product page. */
export function productSocialPreview(
  product: CatalogProduct,
  requestUrl: string,
  configuredOrigin?: string,
  priceMetadataAvailable = false,
): Array<SocialMeta> {
  const origin = webUrl(configuredOrigin ?? requestUrl)?.origin;
  const title = product.title.trim();
  const description = product.description
    .replaceAll(/<[^>]*>/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  const page = origin ? `${origin}/products/${encodeURIComponent(product.id)}` : undefined;
  const hasImage = [product.image, ...(product.galleryImages ?? [])].some(
    (candidate) => candidate && page && webUrl(candidate, page),
  );
  const tags: Array<SocialMeta> = [
    property("og:type", "product"),
    property("og:title", title),
    { name: "twitter:card", content: hasImage ? "summary_large_image" : "summary" },
  ];
  if (page) {
    tags.push(property("og:url", page));
  }
  if (description) {
    tags.push(property("og:description", description));
  }
  const images = new Set<string>();
  for (const candidate of [product.image, ...(product.galleryImages ?? [])]) {
    const url = candidate && page ? webUrl(candidate, page)?.href : undefined;
    if (url && !images.has(url)) {
      images.add(url);
      tags.push(property("og:image", url), property("og:image:alt", title));
      if (images.size === 6) {
        break;
      }
    }
  }
  const brand = product.brand
    ?.replaceAll(/<[^>]*>/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (brand) {
    tags.push(property("product:brand", brand), property("og:brand", brand));
  }
  const addPrice = (
    entry: Pick<
      CatalogProduct["variants"][number],
      "price" | "regularPrice" | "onSale" | "saleDates"
    >,
  ) => {
    const onSale = entry.onSale === true && entry.regularPrice !== undefined;
    tags.push(
      property("product:price:amount", priceAmount(entry.price)),
      property("product:price:currency", entry.price.currency),
      property(
        "og:price:amount",
        priceAmount(onSale ? (entry.regularPrice ?? entry.price) : entry.price),
      ),
      property("og:price:currency", entry.price.currency),
    );
    if (onSale && entry.regularPrice) {
      tags.push(
        property("product:sale_price:amount", priceAmount(entry.price)),
        property("product:sale_price:currency", entry.price.currency),
        property("og:price:standard_amount", priceAmount(entry.regularPrice)),
      );
      for (const boundary of ["start", "end"] as const) {
        const date = entry.saleDates?.[boundary];
        if (date && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/.test(date)) {
          tags.push(
            property(`product:sale_price_dates:${boundary}`, date),
            property(`og:price:${boundary}_date`, date),
          );
        }
      }
    }
  };
  if (priceMetadataAvailable && product.productType === "external" && product.external?.price) {
    addPrice({ ...product.external, price: product.external.price });
  }
  if (priceMetadataAvailable && product.productType === "simple" && product.variants.length === 1) {
    const variant = product.variants[0];
    if (variant) {
      addPrice(variant);
    }
  }
  if (product.variants.length > 0 && !product.groupedChildren && !product.external) {
    const purchasable = product.variants.filter((variant) => variant.inStock);
    if (purchasable.length === 0) {
      tags.push(property("og:availability", "out of stock"));
    } else if (purchasable.every((variant) => variant.onBackorder)) {
      tags.push(property("og:availability", "backorder"));
    }
    // Purchasable variants can also be silent backorders.
  }
  const rating = product.ratingSummary;
  if (
    product.reviewsEnabled !== false &&
    rating &&
    rating.count > 0 &&
    rating.averageRating >= 1 &&
    rating.averageRating <= 5
  ) {
    tags.push(
      property("og:rating", String(rating.averageRating)),
      property("og:rating_scale", "5"),
      property("og:rating_count", String(rating.count)),
    );
  }
  return tags;
}

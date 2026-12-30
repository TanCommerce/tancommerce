import { hasDynamicPriceDisplaySuffix } from "./tax-price-suffix.ts";
import { z } from "zod";
import {
  displayCatalogTaxPrice,
  loadPublishedProductTaxProfiles,
  loadTaxClassRegistry,
  loadPublishedTaxRateCandidates,
  loadStoreCheckoutTaxPolicy,
} from "tancommerce";
import type { TaxDestination } from "tancommerce";
import type { CatalogProduct } from "tancommerce/catalog";
import { cmsCheckoutRequest } from "./checkout-host.ts";

const cartDestinationSchema = z.object({
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/),
  region: z.string().trim().max(128).optional(),
  postcode: z.string().trim().max(32).optional(),
  city: z.string().trim().max(128).optional(),
});
const cartForTaxDisplaySchema = z.object({
  result: z.object({
    checkoutDestination: cartDestinationSchema.optional(),
    billingDestination: cartDestinationSchema.optional(),
  }),
});

export type CatalogTaxPricePresentation = Readonly<{
  products: Array<CatalogProduct>;
  priceDisplaySuffix: string;
  taxDisplayUnavailable: boolean;
  taxDisplayMessage: string;
}>;

function productIds(products: ReadonlyArray<CatalogProduct>): Array<string> {
  return [
    ...new Set(
      products.flatMap((product) => [
        product.id,
        ...(product.groupedChildren?.map((child) => child.id) ?? []),
      ]),
    ),
  ];
}

function taxDestinationFromCart(
  request: Request,
  calculationBasedOn: "shipping" | "billing" | "base",
  shopTaxAddress: TaxDestination | undefined,
): Promise<TaxDestination | undefined> {
  if (calculationBasedOn === "base") {
    return Promise.resolve(shopTaxAddress);
  }
  return cmsCheckoutRequest(request, "tancommerceGetCart", {})
    .then(async (response) => {
      if (!response.ok) {
        return shopTaxAddress;
      }
      const body: unknown = await response.json();
      const cart = cartForTaxDisplaySchema.safeParse(body).data?.result;
      const selected =
        calculationBasedOn === "shipping" ? cart?.checkoutDestination : cart?.billingDestination;
      return (
        (selected
          ? {
              country: selected.country.toUpperCase(),
              ...(selected.region ? { region: selected.region } : null),
              ...(selected.postcode ? { postcode: selected.postcode } : null),
              ...(selected.city ? { city: selected.city } : null),
            }
          : undefined) ?? shopTaxAddress
      );
    })
    .catch(() => shopTaxAddress);
}

export function transformCatalogProductTaxDisplay(
  product: CatalogProduct,
  profiles: Awaited<ReturnType<typeof loadPublishedProductTaxProfiles>>,
  rates: Awaited<ReturnType<typeof loadPublishedTaxRateCandidates>>,
  publishedTaxClasses: ReadonlySet<string>,
  removedTaxClasses: ReadonlySet<string>,
  destination: TaxDestination,
  baseDestination: TaxDestination,
  priceBasis: "exclusive" | "inclusive",
  displayBasis: "exclusive" | "inclusive",
  suffix = "",
): CatalogProduct {
  const convert = (productId: string, amount: number, basis = displayBasis) => {
    const profile = profiles.get(productId);
    if (!profile) {
      throw new Error("A published catalog product tax profile is missing.");
    }
    return displayCatalogTaxPrice({
      amount,
      taxStatus: profile.taxStatus,
      taxClass: profile.taxClass,
      priceBasis,
      displayBasis: basis,
      destination,
      baseDestination,
      rates,
      publishedTaxClasses,
      removedTaxClasses,
    });
  };
  const taxSuffix = (productId: string, price: { currency: string; amount: number }) => {
    if (!hasDynamicPriceDisplaySuffix(suffix) || profiles.get(productId)?.taxStatus !== "taxable") {
      return undefined;
    }
    return {
      template: suffix,
      includingTax: { ...price, amount: convert(productId, price.amount, "inclusive") },
      excludingTax: { ...price, amount: convert(productId, price.amount, "exclusive") },
    };
  };
  const displayVariant = (
    productId: string,
    variant: CatalogProduct["variants"][number],
  ): CatalogProduct["variants"][number] => {
    return {
      ...variant,
      price: { ...variant.price, amount: convert(productId, variant.price.amount) },
      taxPriceSuffix: taxSuffix(productId, variant.price),
      ...(variant.regularPrice
        ? {
            regularPrice: {
              ...variant.regularPrice,
              amount: convert(productId, variant.regularPrice.amount),
            },
          }
        : null),
    };
  };

  return {
    ...product,
    variants: product.variants.map((variant) => displayVariant(product.id, variant)),
    ...(product.external?.price
      ? {
          external: {
            ...product.external,
            taxPriceSuffix: taxSuffix(product.id, product.external.price),
            price: {
              ...product.external.price,
              amount: convert(product.id, product.external.price.amount),
            },
            ...(product.external.regularPrice
              ? {
                  regularPrice: {
                    ...product.external.regularPrice,
                    amount: convert(product.id, product.external.regularPrice.amount),
                  },
                }
              : null),
          },
        }
      : null),
    ...(product.groupedChildren
      ? {
          groupedChildren: product.groupedChildren.map((child) => ({
            ...child,
            variants: child.variants.map((variant) => displayVariant(child.id, variant)),
          })),
        }
      : null),
  };
}

/** Resolve catalog prices server-side using private product tax profiles and published rates. */
export async function loadCatalogTaxPricePresentation(
  request: Request,
  products: ReadonlyArray<CatalogProduct>,
): Promise<CatalogTaxPricePresentation> {
  const policy = await loadStoreCheckoutTaxPolicy();
  const unchanged = {
    products: [...products],
    priceDisplaySuffix:
      !policy.enabled || hasDynamicPriceDisplaySuffix(policy.priceDisplaySuffix)
        ? ""
        : policy.priceDisplaySuffix,
    taxDisplayUnavailable: false,
    taxDisplayMessage: "",
  };
  if (
    !policy.enabled ||
    products.length === 0 ||
    (policy.taxDisplayShop === policy.priceBasis &&
      policy.priceBasis !== "inclusive" &&
      !hasDynamicPriceDisplaySuffix(policy.priceDisplaySuffix))
  ) {
    return unchanged;
  }

  const destination = await taxDestinationFromCart(
    request,
    policy.calculationBasedOn,
    policy.shopTaxAddress,
  );
  if (!destination) {
    return {
      ...unchanged,
      priceDisplaySuffix: "",
      taxDisplayUnavailable: true,
      taxDisplayMessage: `Prices are shown as entered. ${policy.taxDisplayShop === "inclusive" ? "Tax-inclusive" : "Tax-exclusive"} prices need a tax location.`,
    };
  }
  if (policy.priceBasis === "inclusive" && !policy.shopTaxAddress) {
    return {
      ...unchanged,
      priceDisplaySuffix: "",
      taxDisplayUnavailable: true,
      taxDisplayMessage: "Inclusive catalog prices need a configured shop tax address.",
    };
  }

  try {
    const profiles = await loadPublishedProductTaxProfiles(productIds(products));
    const [rates, taxClassRegistry] = await Promise.all([
      loadPublishedTaxRateCandidates(),
      loadTaxClassRegistry(),
    ]);
    return {
      ...unchanged,
      products: products.map((product) =>
        transformCatalogProductTaxDisplay(
          product,
          profiles,
          rates,
          taxClassRegistry.active,
          taxClassRegistry.removed,
          destination,
          policy.shopTaxAddress ?? destination,
          policy.priceBasis,
          policy.taxDisplayShop,
          policy.priceDisplaySuffix,
        ),
      ),
    };
  } catch {
    return {
      ...unchanged,
      priceDisplaySuffix: "",
      taxDisplayUnavailable: true,
      taxDisplayMessage:
        "Tax-adjusted storefront prices are unavailable. Prices are shown as entered.",
    };
  }
}

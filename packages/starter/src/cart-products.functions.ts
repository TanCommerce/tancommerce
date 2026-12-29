import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { productDisplayImage } from "./product-image.tsx";
import type { CompatibleCatalogApi } from "./catalog-api.ts";

/** Look up only products present in the shopper's cart. */
export const loadCartProducts = createServerFn({ method: "POST" })
  .validator(z.object({ ids: z.array(z.string().min(1)).max(100) }))
  .handler(async ({ data }) => {
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    // Generated starters may still use an older released catalog package.
    if (typeof api.readCatalogProduct !== "function") {
      const ids = new Set(data.ids);
      return (await api.readCatalog()).filter((product) => ids.has(product.id));
    }
    const { storefrontBundlesEnabled } = await import("./bundle-storefront.server.ts");
    const lookup = (id: string) =>
      api.readCatalogProduct!(id, { includeBundles: storefrontBundlesEnabled() });
    const products = [];
    for (let offset = 0; offset < data.ids.length; offset += 8) {
      products.push(
        ...(await Promise.all(data.ids.slice(offset, offset + 8).map((id) => lookup(id)))),
      );
    }
    return products.flatMap((product) =>
      product
        ? [
            {
              id: product.id,
              title: product.title,
              image: productDisplayImage(product),
              variants: product.variants.map(({ id, sku, price, regularPrice }) => ({
                id,
                sku,
                price,
                regularPrice,
              })),
            },
          ]
        : [],
    );
  });

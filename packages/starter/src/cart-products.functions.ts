import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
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
    const lookup = api.readCatalogProduct;
    const products = await Promise.all(data.ids.map((id) => lookup(id)));
    return products.flatMap((product) =>
      product ? [{ id: product.id, title: product.title, image: product.image }] : [],
    );
  });

import type { CatalogProduct } from "tancommerce/catalog";
import { z } from "zod";
import { searchProducts } from "./catalog-search.tsx";

export const catalogSearchSchema = z.object({
  q: z.union([z.string(), z.number()]).transform(String).catch("").default(""),
  category: z.union([z.string(), z.number()]).transform(String).default(""),
});

type Category = { id: string; name: string };
type CatalogApi = {
  readCatalog: (options?: { categoryId?: string }) => Promise<Array<CatalogProduct>>;
  readCatalogCategories?: () => Promise<Array<Category>>;
};

/** Keep older released catalog packages usable and fail closed for unsupported filters. */
export async function readCatalogView(
  api: CatalogApi,
  { q, category }: { q: string; category: string },
) {
  const [catalog, categories] = await Promise.all([
    api.readCatalog(),
    api.readCatalogCategories?.() ?? Promise.resolve([]),
  ]);
  let matching = catalog;
  if (category) {
    matching =
      api.readCatalogCategories && categories.some(({ id }) => id === category)
        ? await api.readCatalog({ categoryId: category })
        : [];
  }
  return { catalog, categories, products: searchProducts(matching, q) };
}

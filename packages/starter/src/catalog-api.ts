import type { CatalogProduct, CatalogProductReviewPage } from "tancommerce/catalog";

/** The targeted lookup is optional in previously released catalog packages. */
export type CompatibleCatalogApi = {
  readCatalog: () => Promise<Array<CatalogProduct>>;
  readCatalogProduct?: (id: string) => Promise<CatalogProduct | null>;
  readCatalogProductReviews?: (
    id: string,
    options?: { page?: number; pageSize?: number },
  ) => Promise<CatalogProductReviewPage>;
};

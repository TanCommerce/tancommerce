import type {
  CatalogProduct,
  CatalogProductLinks,
  CatalogProductReviewPage,
} from "tancommerce/catalog";

/** The targeted lookup is optional in previously released catalog packages. */
export type CompatibleCatalogApi = {
  readCatalog: () => Promise<Array<CatalogProduct>>;
  readCatalogProduct?: (id: string) => Promise<CatalogProduct | null>;
  readCatalogProductLinks?: (id: string) => Promise<CatalogProductLinks>;
  readCatalogRelatedProducts?: (id: string, limit?: number) => Promise<Array<CatalogProduct>>;
  readCatalogProductReviews?: (
    id: string,
    options?: { page?: number; pageSize?: number },
  ) => Promise<CatalogProductReviewPage>;
};

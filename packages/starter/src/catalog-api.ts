import type {
  CatalogAttribute,
  CatalogProduct,
  CatalogProductLinks,
  CatalogProductReviewPage,
} from "tancommerce/catalog";

/** The targeted lookup is optional in previously released catalog packages. */
export type CompatibleCatalogApi = {
  readCatalog: (options?: { includeBundles?: boolean }) => Promise<Array<CatalogProduct>>;
  readCatalogAttributes?: () => Promise<Array<CatalogAttribute>>;
  readCatalogVariationOptions?: (id: string) => Promise<Array<CatalogAttribute>>;
  readCatalogProductDescriptiveAttributes?: (id: string) => Promise<Array<CatalogAttribute>>;
  readCatalogDefaultVariationTerms?: (id: string) => Promise<Array<string>>;
  resolveCatalogVariation?: (
    id: string,
    terms: ReadonlyArray<string>,
  ) => Promise<{ id: string; sku: string; requiresSelection?: true } | null>;
  readCatalogProduct?: (
    id: string,
    options?: { includeBundles?: boolean },
  ) => Promise<CatalogProduct | null>;
  readCatalogProductLinks?: (id: string) => Promise<CatalogProductLinks>;
  readCatalogRelatedProducts?: (id: string, limit?: number) => Promise<Array<CatalogProduct>>;
  readCatalogProductReviews?: (
    id: string,
    options?: { page?: number; pageSize?: number },
  ) => Promise<CatalogProductReviewPage>;
};

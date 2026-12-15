import type { CatalogProduct } from "tancommerce/catalog";

/** Keep generated starters compatible with the published catalog package. */
export function searchProducts(products: Array<CatalogProduct>, query: string) {
  const search = query.trim().toLowerCase();
  return products.filter(
    (product) =>
      product.title.toLowerCase().includes(search) ||
      product.description.toLowerCase().includes(search) ||
      product.variants.some((variant) => variant.sku.toLowerCase().includes(search)),
  );
}

export function CatalogSearch({ search }: { search: string }) {
  return (
    <form className="shop-search" action="/#shop" method="get" role="search">
      <label htmlFor="catalog-search">Search products</label>{" "}
      <input id="catalog-search" name="q" type="search" defaultValue={search} />{" "}
      <button type="submit">Search</button> {search && <a href="/#shop">Clear search</a>}
    </form>
  );
}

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

export function CatalogSearch({
  search,
  category = "",
  categories,
}: {
  search: string;
  category?: string;
  categories?: Array<{ id: string; name: string }>;
}) {
  const clearSearch = category ? `/?category=${encodeURIComponent(category)}#shop` : "/#shop";
  return (
    <form className="shop-search" action="/#shop" method="get" role="search">
      <label htmlFor="catalog-search">Search products</label>{" "}
      <input id="catalog-search" name="q" type="search" defaultValue={search} />{" "}
      {categories && (categories.length > 0 || category) && (
        <>
          <label htmlFor="catalog-category">Category</label>{" "}
          <select id="catalog-category" name="category" defaultValue={category}>
            <option value="">All categories</option>
            {category && !categories.some(({ id }) => id === category) && (
              <option value={category}>Unavailable category</option>
            )}
            {categories.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>{" "}
        </>
      )}
      <button type="submit">Search</button> {search && <a href={clearSearch}>Clear search</a>}
    </form>
  );
}

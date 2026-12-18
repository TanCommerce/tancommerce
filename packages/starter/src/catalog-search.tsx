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
  tag = "",
  tags,
  order = "menu-order",
  orderingAvailable = false,
}: {
  search: string;
  category?: string;
  categories?: Array<{ id: string; name: string }>;
  tag?: string;
  tags?: Array<{ id: string; name: string }>;
  order?: "menu-order" | "title-asc" | "title-desc" | "price-asc" | "price-desc" | "rating";
  orderingAvailable?: boolean;
}) {
  const query = [
    category && `category=${encodeURIComponent(category)}`,
    tag && `tag=${encodeURIComponent(tag)}`,
    order !== "menu-order" && order && `order=${order}`,
  ]
    .filter(Boolean)
    .join("&");
  const clearSearch = query ? `/?${query}#shop` : "/#shop";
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
      {tags && (tags.length > 0 || tag) && (
        <>
          <label htmlFor="catalog-tag">Tag</label>{" "}
          <select id="catalog-tag" name="tag" defaultValue={tag}>
            <option value="">All tags</option>
            {tag && !tags.some(({ id }) => id === tag) && (
              <option value={tag}>Unavailable tag</option>
            )}
            {tags.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>{" "}
        </>
      )}
      {orderingAvailable && (
        <>
          <label htmlFor="catalog-order">Sort products</label>{" "}
          <select id="catalog-order" name="order" defaultValue={order}>
            <option value="menu-order">Default sorting</option>
            <option value="title-asc">Name: A to Z</option>
            <option value="title-desc">Name: Z to A</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="rating">Average rating</option>
          </select>{" "}
        </>
      )}
      <button type="submit">Search</button> {search && <a href={clearSearch}>Clear search</a>}
    </form>
  );
}

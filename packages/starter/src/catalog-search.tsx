import type { CatalogOrder } from "./catalog-view.ts";
import type { CatalogProduct } from "tancommerce/catalog";
import type { FormEvent } from "react";
import {
  catalogAvailabilityStatuses,
  catalogFilterCurrencies,
  catalogFilterQuery,
  catalogPriceMinorUnits,
  selectedCatalogAvailability,
} from "./catalog-filter-state.ts";
import type { CatalogFilterSearch } from "./catalog-filter-state.ts";
import { CatalogTaxonomySelect } from "./catalog-taxonomy-select.tsx";
import { catalogTaxonomyQuery } from "./catalog-taxonomy-state.ts";
import type { CatalogTaxonomySelection } from "./catalog-taxonomy-state.ts";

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

function validateFilterForm(event: FormEvent<HTMLFormElement>) {
  const form = event.currentTarget;
  const min = form.querySelector<HTMLInputElement>('[name="minPrice"]');
  const max = form.querySelector<HTMLInputElement>('[name="maxPrice"]');
  const currency = form.querySelector<HTMLSelectElement>('[name="currency"]');
  if (!min || !max || !currency) {
    return;
  }
  min.setCustomValidity("");
  max.setCustomValidity("");
  const minAmount = min.value ? catalogPriceMinorUnits(min.value, currency.value) : undefined;
  const maxAmount = max.value ? catalogPriceMinorUnits(max.value, currency.value) : undefined;
  const invalid =
    (min.value && minAmount === undefined) ||
    (max.value && maxAmount === undefined) ||
    ((min.value || max.value) && !currency.value) ||
    (minAmount !== undefined && maxAmount !== undefined && minAmount > maxAmount);
  if (invalid) {
    event.preventDefault();
    const field = max.value ? max : min;
    field.setCustomValidity("Choose a currency and valid price bounds.");
    field.reportValidity();
  }
}

export function CatalogSearch({
  search,
  category = "",
  categories,
  tag = "",
  tags,
  order,
  orderingAvailable = false,
  dateOrderingAvailable = false,
  relevanceAvailable = false,
  popularityOrderingAvailable = false,
  filters = {},
  filtersAvailable = false,
  stockMultiSelectAvailable = false,
  multiSelectAvailable = false,
  categoryIds,
  tagIds,
  attributeTermIds,
  attributes,
  onSearch,
}: {
  search: string;
  category?: string;
  categories?: Array<{ id: string; name: string }>;
  tag?: string;
  tags?: Array<{ id: string; name: string }>;
  order?: CatalogOrder;
  orderingAvailable?: boolean;
  dateOrderingAvailable?: boolean;
  relevanceAvailable?: boolean;
  popularityOrderingAvailable?: boolean;
  filters?: CatalogFilterSearch;
  filtersAvailable?: boolean;
  stockMultiSelectAvailable?: boolean;
  multiSelectAvailable?: boolean;
  attributes?: Array<{ id: string; name: string; terms: Array<{ id: string; name: string }> }>;
  onSearch?: (query: string) => void;
} & CatalogTaxonomySelection) {
  const query = [
    category && `category=${encodeURIComponent(category)}`,
    tag && `tag=${encodeURIComponent(tag)}`,
    order && order !== "menu-order" && `order=${order}`,
    ...catalogFilterQuery(filters),
    ...catalogTaxonomyQuery({ categoryIds, tagIds, attributeTermIds }),
  ]
    .filter(Boolean)
    .join("&");
  const clearSearch = query ? `/?${query}#shop` : "/#shop";
  return (
    <form
      key={JSON.stringify([search, query, filters])}
      className="shop-search"
      action="/#shop"
      method="get"
      role="search"
      onSubmit={(event) => {
        validateFilterForm(event);
        if (event.defaultPrevented || !onSearch) {
          return;
        }
        const params = new URLSearchParams();
        for (const [key, value] of new FormData(event.currentTarget)) {
          if (typeof value === "string") {
            params.append(key, value);
          }
        }
        event.preventDefault();
        onSearch(params.toString());
      }}
      onChange={(event) => {
        for (const field of event.currentTarget.querySelectorAll<HTMLInputElement>(
          '[name="minPrice"], [name="maxPrice"]',
        )) {
          field.setCustomValidity("");
        }
      }}
    >
      <label htmlFor="catalog-search">Search products</label>{" "}
      <input id="catalog-search" name="q" type="search" defaultValue={search} />{" "}
      {multiSelectAvailable &&
        categories &&
        (categories.length > 0 || category || categoryIds?.length) && (
          <CatalogTaxonomySelect
            name="categoryIds"
            label="Categories"
            options={categories}
            selected={[...(category ? [category] : []), ...(categoryIds ?? [])]}
          />
        )}
      {multiSelectAvailable && tags && (tags.length > 0 || tag || tagIds?.length) && (
        <CatalogTaxonomySelect
          name="tagIds"
          label="Tags"
          options={tags}
          selected={[...(tag ? [tag] : []), ...(tagIds ?? [])]}
        />
      )}
      {attributes?.map((attribute) => (
        <CatalogTaxonomySelect
          key={attribute.id}
          name="attributeTermIds"
          label={attribute.name}
          options={attribute.terms}
          selected={(attributeTermIds ?? []).filter((id) =>
            attribute.terms.some((term) => term.id === id),
          )}
        />
      ))}
      {!multiSelectAvailable && categories && (categories.length > 0 || category) && (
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
      {!multiSelectAvailable && tags && (tags.length > 0 || tag) && (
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
      {filtersAvailable && (
        <>
          <label htmlFor="catalog-currency">Price currency</label>{" "}
          <select id="catalog-currency" name="currency" defaultValue={filters.currency ?? ""}>
            <option value="">Any currency</option>
            {catalogFilterCurrencies.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>{" "}
          <label htmlFor="catalog-min-price">Minimum price</label>{" "}
          <input
            id="catalog-min-price"
            name="minPrice"
            inputMode="decimal"
            defaultValue={filters.minPrice ?? ""}
          />{" "}
          <label htmlFor="catalog-max-price">Maximum price</label>{" "}
          <input
            id="catalog-max-price"
            name="maxPrice"
            inputMode="decimal"
            defaultValue={filters.maxPrice ?? ""}
          />{" "}
          {stockMultiSelectAvailable ? (
            <fieldset className="catalog-availability-filter">
              <legend>Availability</legend>
              {catalogAvailabilityStatuses.map((availability) => {
                const selected = selectedCatalogAvailability(filters.availability, availability);
                const label =
                  availability === "in-stock"
                    ? "In stock"
                    : availability === "out-of-stock"
                      ? "Out of stock"
                      : "On backorder";
                return (
                  <label key={availability}>
                    <input
                      type="checkbox"
                      name="availability"
                      value={availability}
                      defaultChecked={selected}
                    />{" "}
                    {label}
                  </label>
                );
              })}
            </fieldset>
          ) : (
            <>
              <label htmlFor="catalog-availability">Availability</label>{" "}
              <select
                id="catalog-availability"
                name="availability"
                defaultValue={typeof filters.availability === "string" ? filters.availability : ""}
              >
                <option value="">Any availability</option>
                <option value="purchasable">Available</option>
                <option value="unavailable">Unavailable</option>
              </select>{" "}
            </>
          )}
          <label htmlFor="catalog-rating">Minimum rating</label>{" "}
          <select id="catalog-rating" name="rating" defaultValue={filters.rating ?? ""}>
            <option value="">Any rating</option>
            {(["1", "2", "3", "4", "5"] as const).map((rating) => (
              <option key={rating} value={rating}>
                {rating} stars and up
              </option>
            ))}
          </select>{" "}
        </>
      )}
      {orderingAvailable && (
        <>
          <label htmlFor="catalog-order">Sort products</label>{" "}
          <select id="catalog-order" name="order" defaultValue={order ?? ""}>
            <option value="">Default sorting</option>
            <option value="menu-order">Catalog order</option>
            {relevanceAvailable && <option value="relevance">Relevance</option>}
            <option value="title-asc">Name: A to Z</option>
            <option value="title-desc">Name: Z to A</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="rating">Average rating</option>
            {dateOrderingAvailable && <option value="date-desc">Newest first</option>}
            {popularityOrderingAvailable && <option value="popularity">Popularity</option>}
          </select>{" "}
        </>
      )}
      <button type="submit">Search</button> {search && <a href={clearSearch}>Clear search</a>}
    </form>
  );
}

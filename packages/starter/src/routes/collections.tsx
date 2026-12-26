import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { catalogSearchSchema, readCatalogView } from "../catalog-view.ts";
import {
  collectionKeys,
  collectionSearchParams,
  parseCollectionSearch,
  validateCollectionQuery,
} from "../catalog-collection-state.ts";
import type { CollectionKey, CollectionSearch } from "../catalog-collection-state.ts";
import { StoreShell } from "../store-shell.tsx";

const load = createServerFn({ method: "GET" })
  .validator(z.object({ recent: catalogSearchSchema, all: catalogSearchSchema }))
  .handler(async ({ data }) => {
    const api = await import("tancommerce/catalog");
    const [recent, all] = await Promise.all([
      readCatalogView(api, { ...data.recent, order: "date-desc" }, 6, true),
      readCatalogView(api, { ...data.all, order: "menu-order" }, 6, true),
    ]);
    return { recent, all };
  });

export const Route = createFileRoute("/collections")({
  validateSearch: validateCollectionQuery,
  loaderDeps: ({ search }) => parseCollectionSearch(search),
  loader: ({ deps }) => load({ data: deps }),
  head: () => ({ meta: [{ title: "Product collections" }] }),
  component: Collections,
});

function Collections() {
  const views = Route.useLoaderData();
  const search = parseCollectionSearch(Route.useSearch());
  function pageUrl(key: CollectionKey, page: number) {
    const params = new URLSearchParams();
    for (const collection of collectionKeys) {
      const values = collectionSearchParams(
        collection,
        collection === key ? { ...search[collection], page } : search[collection],
      );
      for (const [name, value] of values) {
        params.append(name, value);
      }
    }
    return `/collections?${params.toString()}#${key}`;
  }
  return (
    <StoreShell>
      <div>
        <h1>Product collections</h1>
        {collectionKeys.map((key) => (
          <CollectionSection
            key={key}
            collection={key}
            search={search[key]}
            otherParams={collectionSearchParams(
              key === "recent" ? "all" : "recent",
              search[key === "recent" ? "all" : "recent"],
            )}
            view={views[key]}
            pageUrl={pageUrl}
          />
        ))}
      </div>
    </StoreShell>
  );
}

function CollectionSection({
  collection,
  search,
  otherParams,
  view,
  pageUrl,
}: {
  collection: CollectionKey;
  search: CollectionSearch;
  otherParams: URLSearchParams;
  view: Awaited<ReturnType<typeof readCatalogView>>;
  pageUrl: (key: CollectionKey, page: number) => string;
}) {
  const selected = new Set(search.attributeTermIds ?? []);
  const page = search.page ?? 1;
  const retainedParams = collectionSearchParams(collection, {
    ...search,
    q: "",
    categoryIds: undefined,
    attributeTermIds: undefined,
    page: undefined,
  });
  return (
    <section id={collection}>
      <h2>{collection === "recent" ? "Recently added" : "All products"}</h2>
      <form action={`/collections#${collection}`} method="get">
        {[...otherParams].map(([name, value], index) => (
          <input key={index} type="hidden" name={name} value={value} />
        ))}
        {[...retainedParams].map(([name, value], index) => (
          <input key={`retained-${index}`} type="hidden" name={name} value={value} />
        ))}
        <label>
          Search
          <input name={`${collection}.q`} defaultValue={search.q} />
        </label>
        <fieldset>
          <legend>Categories</legend>
          {view.categories.map(({ id, name }) => (
            <label key={id}>
              <input
                type="checkbox"
                name={`${collection}.categoryIds`}
                value={id}
                defaultChecked={search.categoryIds?.includes(id)}
              />
              {name}
            </label>
          ))}
        </fieldset>
        {view.attributes.map((attribute) => (
          <fieldset key={attribute.id}>
            <legend>{attribute.name}</legend>
            {attribute.terms.map(({ id, name, count }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  name={`${collection}.attributeTermIds`}
                  value={id}
                  defaultChecked={selected.has(id)}
                />
                {name}
                {count !== undefined ? ` (${count})` : ""}
              </label>
            ))}
          </fieldset>
        ))}
        <button type="submit">Apply filters</button>
      </form>
      {view.unavailable && <p role="status">This browsing option is unavailable.</p>}
      <ul>
        {view.products.map(({ id, title }) => (
          <li key={id}>
            <a href={`/products/${encodeURIComponent(id)}`}>{title}</a>
          </li>
        ))}
      </ul>
      {view.pagination && (
        <nav aria-label={`${collection} pages`}>
          {page > 1 && <a href={pageUrl(collection, page - 1)}>Previous</a>}
          {page < view.pagination.pageCount && <a href={pageUrl(collection, page + 1)}>Next</a>}
        </nav>
      )}
    </section>
  );
}

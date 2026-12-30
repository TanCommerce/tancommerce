import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { catalogSearchSchema, readCatalogView } from "../catalog-view.ts";
import { CollectionFilters } from "../catalog-collection-filters.tsx";
import {
  collectionKeys,
  collectionSearchParams,
  parseCollectionSearch,
  validateCollectionQuery,
} from "../catalog-collection-state.ts";
import type { CollectionKey, CollectionSearch } from "../catalog-collection-state.ts";
import { StoreShell } from "../store-shell.tsx";
import { parseStoreSearch } from "../store-search.ts";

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
  const navigate = Route.useNavigate();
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
            onSearch={(query) => {
              void navigate({
                to: "/collections",
                search: validateCollectionQuery(parseStoreSearch(`?${query}`)),
                hash: key,
              });
            }}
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
  onSearch,
}: {
  collection: CollectionKey;
  search: CollectionSearch;
  otherParams: URLSearchParams;
  view: Awaited<ReturnType<typeof readCatalogView>>;
  pageUrl: (key: CollectionKey, page: number) => string;
  onSearch: (query: string) => void;
}) {
  const page = search.page ?? 1;
  return (
    <section id={collection}>
      <h2>{collection === "recent" ? "Recently added" : "All products"}</h2>
      <CollectionFilters
        onSearch={onSearch}
        collection={collection}
        search={search}
        otherParams={otherParams}
        view={view}
      />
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

import type { CatalogOrder } from "./catalog-view.ts";

function catalogUrl(q: string, category: string, tag: string, order?: CatalogOrder, page?: number) {
  const query = [
    q && `q=${encodeURIComponent(q)}`,
    category && `category=${encodeURIComponent(category)}`,
    tag && `tag=${encodeURIComponent(tag)}`,
    order && order !== "menu-order" && `order=${order}`,
    page && `page=${page}`,
  ]
    .filter(Boolean)
    .join("&");
  return query ? `/?${query}#shop` : "/#shop";
}

export function CatalogReset({
  q,
  category,
  tag = "",
}: {
  q: string;
  category: string;
  tag?: string;
}) {
  return <a href={catalogUrl(q, category, tag)}>Reset browsing</a>;
}

export function CatalogPagination({
  page,
  pageCount,
  q,
  category,
  tag = "",
  order,
}: {
  page: number;
  pageCount: number;
  q: string;
  category: string;
  tag?: string;
  order: CatalogOrder;
}) {
  function pageUrl(target: number) {
    return catalogUrl(q, category, tag, order, target);
  }
  return (
    <nav className="shop-pagination" aria-label="Catalog pages">
      {(page > 2 || page > pageCount) && <a href={pageUrl(1)}>First page</a>}{" "}
      {page > 1 && page <= pageCount + 1 && <a href={pageUrl(page - 1)}>Previous page</a>}{" "}
      <span>
        Page {page} of {pageCount}
      </span>{" "}
      {page < pageCount && <a href={pageUrl(page + 1)}>Next page</a>}
    </nav>
  );
}

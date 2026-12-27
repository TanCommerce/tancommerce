import { z } from "zod";
import type { CatalogProduct } from "./catalog.ts";
import { projectUcpCatalogProduct } from "./ucp-catalog.ts";

const amount = z.int().nonnegative().safe();
const inputSchema = z
  .strictObject({
    query: z.string().trim().min(1).max(200).optional(),
    filters: z
      .strictObject({
        categories: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
        price: z
          .strictObject({ min: amount.optional(), max: amount.optional() })
          .refine((price) => price.min !== undefined || price.max !== undefined)
          .refine(
            (price) => price.min === undefined || price.max === undefined || price.min <= price.max,
          )
          .optional(),
      })
      .optional(),
    context: z
      .strictObject({
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
      })
      .optional(),
    pagination: z
      .strictObject({
        cursor: z.string().min(1).max(65_536).optional(),
        limit: z.int().min(1).max(100).optional(),
      })
      .optional(),
  })
  .refine((input) => Boolean(input.query || input.filters?.categories || input.filters?.price));

export interface AuthorizedUcpCatalogEntry {
  product: CatalogProduct;
  /** Merchant category values already authorized for this product. */
  categories: Array<string>;
  variantTitles?: Readonly<Record<string, string>>;
}

/**
 * Search a host-authorized catalog snapshot. The host owns consent, visibility,
 * rate limits and transport. This helper never loads or publishes catalog data.
 */
export function searchUcpCatalog(entries: Array<AuthorizedUcpCatalogEntry>, request: unknown) {
  const parsed = inputSchema.safeParse(request);
  if (!parsed.success) {
    return { status: "invalid_request" } as const;
  }
  const { query, filters, context, pagination } = parsed.data;
  if (filters?.price && !context?.currency) {
    return { status: "invalid_request" } as const;
  }
  const criteria = JSON.stringify([
    query?.toLowerCase() ?? null,
    filters ?? null,
    context?.currency ?? null,
  ]);
  if (criteria.length > 2000) {
    return { status: "invalid_request" } as const;
  }
  let after: string | undefined;
  if (pagination?.cursor) {
    try {
      const cursor: unknown = JSON.parse(decodeURIComponent(pagination.cursor));
      const value = z
        .strictObject({
          version: z.literal(1),
          criteria: z.string(),
          after: z.string().min(1).max(256),
        })
        .safeParse(cursor);
      if (!value.success || value.data.criteria !== criteria) {
        return { status: "invalid_cursor" } as const;
      }
      after = value.data.after;
    } catch {
      return { status: "invalid_cursor" } as const;
    }
  }
  const seen = new Set<string>();
  const matches = [];
  for (const entry of entries) {
    const { product } = entry;
    if (seen.has(product.id) || product.id.length > 256) {
      return { status: "unsupported_catalog" } as const;
    }
    seen.add(product.id);
    const text = query?.toLowerCase();
    if (
      text &&
      ![product.title, product.description, ...product.variants.map((v) => v.sku)].some((value) =>
        value.toLowerCase().includes(text),
      )
    ) {
      continue;
    }
    if (
      filters?.categories &&
      !filters.categories.some((category) => entry.categories.includes(category))
    ) {
      continue;
    }
    let selected = product;
    if (filters?.price) {
      const { min, max } = filters.price;
      if (product.variants.some((variant) => variant.price.currency !== context?.currency)) {
        return { status: "unsupported_currency" } as const;
      }
      selected = {
        ...product,
        variants: product.variants.filter(
          ({ price }) =>
            (min === undefined || price.amount >= min) &&
            (max === undefined || price.amount <= max),
        ),
      };
      if (!selected.variants.length) {
        continue;
      }
    }
    if (
      product.variants.length > 1 &&
      selected.variants.some(
        ({ id }) =>
          !entry.variantTitles ||
          !Object.hasOwn(entry.variantTitles, id) ||
          !entry.variantTitles[id]?.trim(),
      )
    ) {
      return { status: "unsupported_catalog" } as const;
    }
    const projection = projectUcpCatalogProduct(selected, entry.variantTitles);
    if (projection.status !== "projected") {
      return { status: "unsupported_catalog" } as const;
    }
    const categories = [...new Set(entry.categories)].map((value) => ({
      value,
      taxonomy: "merchant",
    }));
    matches.push({ ...projection.product, ...(categories.length ? { categories } : null) });
  }
  matches.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const remaining = after ? matches.filter((product) => product.id > after) : matches;
  const limit = pagination?.limit ?? 10;
  const products = remaining.slice(0, limit);
  const hasNext = remaining.length > limit;
  const last = products.at(-1);
  return {
    status: "ok",
    products,
    pagination: {
      has_next_page: hasNext,
      total_count: matches.length,
      ...(hasNext && last
        ? { cursor: encodeURIComponent(JSON.stringify({ version: 1, criteria, after: last.id })) }
        : null),
    },
  } as const;
}

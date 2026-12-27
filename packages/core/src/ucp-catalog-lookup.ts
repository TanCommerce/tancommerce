import { z } from "zod";
import type { CatalogProduct } from "./catalog.ts";
import { projectUcpCatalogProduct } from "./ucp-catalog.ts";

const amount = z.int().nonnegative().safe();
const schema = z.strictObject({
  ids: z.array(z.string().min(1).max(256)).min(1).max(50),
  filters: z
    .strictObject({
      categories: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
      price: z
        .strictObject({ min: amount.optional(), max: amount.optional() })
        .refine((p) => p.min !== undefined || p.max !== undefined)
        .refine((p) => p.min === undefined || p.max === undefined || p.min <= p.max)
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
});

/** Resolve product and variant IDs in an already authorized host catalog snapshot. */
export function lookupUcpCatalog(
  entries: Array<{
    product: CatalogProduct;
    categories: Array<string>;
    variantTitles?: Readonly<Record<string, string>>;
  }>,
  request: unknown,
) {
  const parsed = schema.safeParse(request);
  if (!parsed.success || (parsed.data.filters?.price && !parsed.data.context?.currency)) {
    return { status: "invalid_request" } as const;
  }
  const { ids, filters, context } = parsed.data;
  const wanted = new Set(ids);
  const allIds = new Set<string>();
  const products = [];
  for (const entry of entries) {
    const { product } = entry;
    const variantIds = new Set(product.variants.map((variant) => variant.id));
    if (variantIds.size !== product.variants.length) {
      return { status: "unsupported_catalog" } as const;
    }
    for (const id of new Set([product.id, ...variantIds])) {
      if (!id || allIds.has(id)) {
        return { status: "unsupported_catalog" } as const;
      }
      allIds.add(id);
    }
    if (
      filters?.categories &&
      !filters.categories.some((category) => entry.categories.includes(category))
    ) {
      continue;
    }
    const variants = product.variants.filter(({ id }) => wanted.has(id) || wanted.has(product.id));
    if (!variants.length) {
      continue;
    }
    if (filters?.price && variants.some(({ price }) => price.currency !== context?.currency)) {
      return { status: "unsupported_currency" } as const;
    }
    const { min, max } = filters?.price ?? {};
    const eligible = variants.filter(
      ({ price }) =>
        (min === undefined || price.amount >= min) && (max === undefined || price.amount <= max),
    );
    if (!eligible.length) {
      continue;
    }
    // A product ID resolves to the first eligible variant in the host's order.
    const featured =
      wanted.has(product.id) && !variantIds.has(product.id) ? eligible[0]?.id : undefined;
    const resolved = eligible.filter(({ id }) => wanted.has(id) || id === featured);
    if (
      product.variants.length > 1 &&
      resolved.some(
        ({ id }) =>
          !entry.variantTitles ||
          !Object.hasOwn(entry.variantTitles, id) ||
          !entry.variantTitles[id]?.trim(),
      )
    ) {
      return { status: "unsupported_catalog" } as const;
    }
    const projection = projectUcpCatalogProduct(
      { ...product, variants: resolved },
      entry.variantTitles,
    );
    if (projection.status !== "projected") {
      return { status: "unsupported_catalog" } as const;
    }
    products.push({
      ...projection.product,
      variants: projection.product.variants.map((variant) => ({
        ...variant,
        inputs: [
          ...(variant.id === featured ? [{ id: product.id, match: "featured" as const }] : []),
          ...(wanted.has(variant.id) ? [{ id: variant.id, match: "exact" as const }] : []),
        ],
      })),
      ...(entry.categories.length
        ? {
            categories: [...new Set(entry.categories)].map((value) => ({
              value,
              taxonomy: "merchant",
            })),
          }
        : null),
    });
  }
  return { status: "ok", products } as const;
}

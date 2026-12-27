import { z } from "zod";
import type { CatalogProduct } from "./catalog.ts";
import { projectUcpCatalogProduct } from "./ucp-catalog.ts";

const selection = z.strictObject({
  name: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
});
const amount = z.int().nonnegative().safe();
const requestSchema = z.strictObject({
  id: z.string().min(1).max(256),
  selected: z.array(selection).max(50).optional(),
  preferences: z.array(z.string().min(1).max(200)).max(50).optional(),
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

type Selection = { name: string; label: string };

export type UcpProductDetailEntry = {
  product: CatalogProduct;
  categories: Array<string>;
  variantTitles?: Readonly<Record<string, string>>;
  /** Complete, concrete selections for each variant. Wildcard variants are unsupported. */
  variantOptions?: Readonly<Record<string, Array<Selection>>>;
};

/** Resolve detail from an already authorized, current storefront snapshot. */
export function getUcpProductDetail(entries: Array<UcpProductDetailEntry>, request: unknown) {
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) {
    return { status: "invalid_request" } as const;
  }
  const { id, selected = [], preferences = [], filters, context } = parsed.data;
  if (
    new Set(selected.map((option) => option.name)).size !== selected.length ||
    new Set(preferences).size !== preferences.length ||
    (filters?.price && !context?.currency)
  ) {
    return { status: "invalid_request" } as const;
  }
  const matches = entries.filter(
    ({ product }) => product.id === id || product.variants.some((variant) => variant.id === id),
  );
  if (!matches.length) {
    return { status: "not_found" } as const;
  }
  if (matches.length !== 1) {
    return { status: "unsupported_catalog" } as const;
  }
  const entry = matches[0];
  const { product } = entry;
  const projection = projectUcpCatalogProduct(product, entry.variantTitles);
  if (projection.status !== "projected") {
    return { status: "unsupported_catalog" } as const;
  }

  const optionsByVariant = new Map<string, Array<Selection>>();
  let names: Array<string> | undefined;
  const combinations = new Set<string>();
  for (const variant of product.variants) {
    const raw = entry.variantOptions?.[variant.id] ?? [];
    const options = z.array(selection).max(50).safeParse(raw);
    if (
      !options.success ||
      new Set(options.data.map((option) => option.name)).size !== options.data.length
    ) {
      return { status: "unsupported_catalog" } as const;
    }
    const current = options.data;
    names ??= current.map((option) => option.name);
    if (
      current.length !== names.length ||
      names.some((name) => !current.some((option) => option.name === name))
    ) {
      return { status: "unsupported_catalog" } as const;
    }
    const key = JSON.stringify(
      names.map((name) => current.find((option) => option.name === name)?.label),
    );
    if (combinations.has(key)) {
      return { status: "unsupported_catalog" } as const;
    }
    combinations.add(key);
    optionsByVariant.set(variant.id, current);
  }
  if (product.variants.length > 1 && !names?.length) {
    return { status: "unsupported_catalog" } as const;
  }
  if (
    filters?.categories &&
    !filters.categories.some((category) => entry.categories.includes(category))
  ) {
    return { status: "not_found" } as const;
  }

  const exactId = id === product.id ? undefined : id;
  const matchesOptions = (variantId: string, choices: Array<Selection>) =>
    choices.every(({ name, label }) =>
      optionsByVariant
        .get(variantId)
        ?.some((option) => option.name === name && option.label === label),
    );
  let effective = exactId ? [...(optionsByVariant.get(exactId) ?? [])] : [...selected];
  if (!exactId) {
    // Drop lower-priority choices until at least one concrete variant exists.
    const priority = [
      ...preferences,
      ...selected.map((option) => option.name).filter((name) => !preferences.includes(name)),
    ];
    while (
      effective.length &&
      !product.variants.some((variant) => matchesOptions(variant.id, effective))
    ) {
      const drop = [...priority]
        .reverse()
        .find((name) => effective.some((option) => option.name === name));
      effective = effective.filter((option) => option.name !== drop);
    }
  }
  let candidates = product.variants.filter((variant) => matchesOptions(variant.id, effective));
  if (!selected.length && !exactId && names?.length) {
    effective = [...(optionsByVariant.get(candidates[0].id) ?? [])];
    candidates = product.variants.filter((variant) => matchesOptions(variant.id, effective));
  }
  if (filters?.price) {
    if (candidates.some((variant) => variant.price.currency !== context?.currency)) {
      return { status: "unsupported_currency" } as const;
    }
    const { min, max } = filters.price;
    candidates = candidates.filter(
      ({ price }) =>
        (min === undefined || price.amount >= min) && (max === undefined || price.amount <= max),
    );
  }
  if (!candidates.length || (exactId && !candidates.some((variant) => variant.id === exactId))) {
    return { status: "not_found" } as const;
  }
  if (exactId) {
    candidates.sort((a, b) => Number(b.id === exactId) - Number(a.id === exactId));
  }
  const featuredId = candidates[0].id;
  const byId = new Map(projection.product.variants.map((variant) => [variant.id, variant]));
  const options = (names ?? []).map((name) => ({
    name,
    values: [
      ...new Set(
        product.variants.flatMap(
          (variant) =>
            optionsByVariant
              .get(variant.id)
              ?.filter((option) => option.name === name)
              .map((option) => option.label) ?? [],
        ),
      ),
    ].map((label) => {
      const other = effective.filter((option) => option.name !== name);
      const matching = product.variants.filter((variant) =>
        matchesOptions(variant.id, [...other, { name, label }]),
      );
      return {
        label,
        exists: matching.length > 0,
        available: matching.some((variant) => variant.inStock),
      };
    }),
  }));
  return {
    status: "ok",
    product: {
      ...projection.product,
      ...(options.length ? { options, selected: effective } : null),
      variants: candidates.map(({ id: variantId }) => ({
        ...byId.get(variantId)!,
        ...(options.length ? { options: optionsByVariant.get(variantId)! } : null),
      })),
    },
    featuredId,
  } as const;
}

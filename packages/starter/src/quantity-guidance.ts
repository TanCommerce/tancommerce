import { z } from "zod";
import { formatMoney } from "tancommerce/money";

const limits = z.object({
  min: z.int().positive().nullable(),
  max: z.int().positive().nullable(),
  step: z.int().positive().nullable(),
});
export const quantityGuidanceSchema = limits.extend({
  combineVariations: z.boolean().optional(),
  individualVariationRule: z.boolean().optional(),
  categoryBoundsCombined: z.boolean().optional(),
  combinedProductRule: limits.optional(),
  categoryRules: z
    .array(limits.extend({ categoryId: z.string() }))
    .max(100)
    .optional(),
});
export type QuantityGuidance = z.infer<typeof quantityGuidanceSchema>;

const describe = (label: string, values: z.infer<typeof limits>) => {
  const parts = [
    values.min === null ? null : `minimum ${values.min}`,
    values.max === null ? null : `maximum ${values.max}`,
    values.step === null ? null : `multiples of ${values.step}`,
  ].filter((part): part is string => part !== null);
  return parts.length ? `${label} · ${parts.join(", ")}` : null;
};

/** Advisory only. Checkout always evaluates current server-side rules. */
export function quantityGuidanceLines(rule: QuantityGuidance | null): Array<string> {
  if (!rule) {
    return [];
  }
  const sameCombined =
    !rule.individualVariationRule &&
    rule.combinedProductRule &&
    rule.min === rule.combinedProductRule.min &&
    rule.max === rule.combinedProductRule.max &&
    rule.step === rule.combinedProductRule.step;
  return [
    sameCombined ? null : describe("Item quantity", rule),
    rule.combinedProductRule
      ? describe("Combined product quantity", rule.combinedProductRule)
      : null,
    ...(rule.categoryRules ?? []).flatMap((category, index) => [
      describe(
        `${rule.categoryBoundsCombined ? "Combined product category" : "Category limit"} ${index + 1}`,
        { ...category, step: null },
      ),
      category.step === null
        ? null
        : `Combined category quantity ${index + 1} · multiples of ${category.step}`,
    ]),
  ].filter((line): line is string => line !== null);
}

/** Include the variants displayed for grouped products as well as ordinary products. */
export function quantityGuidanceVariantIds(
  products: ReadonlyArray<{
    variants: ReadonlyArray<{ id: string }>;
    groupedChildren?: ReadonlyArray<{ variants: ReadonlyArray<{ id: string }> }>;
  }>,
) {
  return products.flatMap((product) => [
    ...product.variants.map(({ id }) => id),
    ...(product.groupedChildren ?? []).flatMap((child) => child.variants.map(({ id }) => id)),
  ]);
}

export function quantityGuidanceFor(
  guidance: Record<string, QuantityGuidance> | undefined,
  variantId: string,
) {
  return guidance && Object.hasOwn(guidance, variantId) ? guidance[variantId] : null;
}

export const orderQuantityGuidanceSchema = z
  .object({
    min: z.int().positive().nullable(),
    max: z.int().positive().nullable(),
    minValue: z.int().nonnegative().safe().nullable().optional(),
    maxValue: z.int().nonnegative().safe().nullable().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  })
  .refine(
    (rule) =>
      (typeof rule.minValue !== "number" && typeof rule.maxValue !== "number") ||
      Boolean(rule.currency),
    "A currency is required for merchandise value limits.",
  );

export type OrderQuantityGuidance = z.infer<typeof orderQuantityGuidanceSchema>;

/** Order limits apply to eligible items, using the configured merchandise currency. */
export function orderQuantityGuidanceLines(
  rule: OrderQuantityGuidance | null,
  cartCurrency?: string | null,
) {
  if (!rule) {
    return [];
  }
  const quantity = [
    rule.min === null ? null : `minimum ${rule.min}`,
    rule.max === null ? null : `maximum ${rule.max}`,
  ].filter((part): part is string => part !== null);
  const values = rule.currency
    ? [
        typeof rule.minValue !== "number"
          ? null
          : `minimum ${formatMoney({ amount: rule.minValue, currency: rule.currency })}`,
        typeof rule.maxValue !== "number"
          ? null
          : `maximum ${formatMoney({ amount: rule.maxValue, currency: rule.currency })}`,
      ].filter((part): part is string => part !== null)
    : [];
  return [
    quantity.length ? `Eligible item quantity · ${quantity.join(", ")}` : null,
    values.length
      ? `Eligible merchandise before coupons, tax, shipping and fees · ${values.join(", ")}`
      : null,
    values.length && cartCurrency && cartCurrency !== rule.currency
      ? `Order value limits require ${rule.currency}.`
      : null,
  ].filter((line): line is string => line !== null);
}

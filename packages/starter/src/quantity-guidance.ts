import { z } from "zod";

const limits = z.object({
  min: z.int().positive().nullable(),
  max: z.int().positive().nullable(),
  step: z.int().positive().nullable(),
});
export const quantityGuidanceSchema = limits.extend({
  combineVariations: z.boolean().optional(),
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
    rule.combinedProductRule &&
    rule.min === rule.combinedProductRule.min &&
    rule.max === rule.combinedProductRule.max &&
    rule.step === rule.combinedProductRule.step;
  return [
    sameCombined ? null : describe("Item quantity", rule),
    rule.combinedProductRule
      ? describe("Combined product quantity", rule.combinedProductRule)
      : null,
    ...(rule.categoryRules ?? []).map((category, index) =>
      describe(`Category limit ${index + 1}`, category),
    ),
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

import { z } from "zod";

const id = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim());
const quantity = z.int().min(0).max(1000);
const componentSchema = z
  .strictObject({
    key: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    productId: id,
    /** An omitted list permits any eligible variant of this product. */
    variantIds: z.array(id).min(1).max(100).optional(),
    /** Published terms for a fixed hidden wildcard variation. */
    fixedAttributeTermIds: z
      .array(id)
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length)
      .transform((ids) => [...ids].sort())
      .optional(),
    min: quantity,
    max: quantity,
    defaultQuantity: quantity,
    pricedIndividually: z.boolean(),
    discountBps: z.int().min(0).max(10_000).default(0),
    visible: z.boolean().default(true),
    shippedIndividually: z.boolean().optional(),
  })
  .refine(
    (component) =>
      component.min <= component.defaultQuantity &&
      component.defaultQuantity <= component.max &&
      (component.pricedIndividually || component.discountBps === 0) &&
      (!component.fixedAttributeTermIds ||
        (!component.visible && component.variantIds?.length === 1)) &&
      (!component.variantIds ||
        new Set(component.variantIds).size === component.variantIds.length) &&
      (component.visible ||
        (component.variantIds?.length === 1 &&
          component.min === component.max &&
          !component.pricedIndividually)),
    "Invalid bundle component limits or pricing.",
  );

export const productBundleSchema = z
  .strictObject({
    currency: z.string().regex(/^[A-Z]{3}$/),
    baseAmount: z.int().nonnegative().safe(),
    layout: z.enum(["standard", "tabular", "grid"]).default("standard"),
    cartEditing: z.boolean().default(false),
    minItems: quantity.optional(),
    maxItems: quantity.optional(),
    shipping: z
      .strictObject({
        mode: z.enum(["assembled", "unassembled"]),
        weight: z.enum(["container", "preserve"]).default("container"),
      })
      .optional(),
    components: z.array(componentSchema).min(1).max(100),
  })
  .refine(
    (bundle) =>
      (bundle.shipping?.mode === "assembled" ||
        bundle.components.every((component) => !component.shippedIndividually)) &&
      new Set(bundle.components.map(({ key }) => key)).size === bundle.components.length &&
      (bundle.minItems === undefined ||
        bundle.maxItems === undefined ||
        bundle.minItems <= bundle.maxItems) &&
      (bundle.minItems ?? 0) <= bundle.components.reduce((sum, item) => sum + item.max, 0) &&
      (bundle.maxItems ?? 100_000) >= bundle.components.reduce((sum, item) => sum + item.min, 0),
    "Invalid bundle limits or duplicate component keys.",
  );

export const productBundleSelectionSchema = z
  .array(
    z.strictObject({
      key: z.string().min(1).max(80),
      variantId: id,
      attributeTermIds: z
        .array(id)
        .min(1)
        .max(100)
        .refine((ids) => new Set(ids).size === ids.length)
        .transform((ids) => [...ids].sort())
        .optional(),
      quantity,
    }),
  )
  .max(100);

export type ProductBundle = z.infer<typeof productBundleSchema>;
export type BundleVariant = {
  id: string;
  productId: string;
  productType: "simple" | "variable";
  currency: string;
  /** Trusted server price in minor units, after applicable catalog pricing. */
  unitAmount: number;
};

/**
 * Resolve shopper selections against server-owned catalog facts. The caller
 * must obtain those facts from the live catalog and recheck stock atomically.
 */
export function resolveProductBundle(
  definition: unknown,
  selection: unknown,
  variants: ReadonlyArray<BundleVariant>,
  bundleQuantity: number,
) {
  const bundle = productBundleSchema.parse(definition);
  const selections = productBundleSelectionSchema.parse(selection);
  z.int().min(1).max(1000).parse(bundleQuantity);
  const byKey = new Map(selections.map((entry) => [entry.key, entry]));
  const byVariant = new Map(variants.map((variant) => [variant.id, variant]));
  if (byKey.size !== selections.length || byVariant.size !== variants.length) {
    throw new Error("Duplicate bundle selection or catalog variant.");
  }
  let count = 0;
  let amount = BigInt(bundle.baseAmount);
  const components: Array<{ key: string; variantId: string; quantity: number; amount: number }> =
    [];
  const stock = new Map<string, number>();
  for (const component of bundle.components) {
    if (!component.visible && byKey.has(component.key)) {
      throw new Error("Hidden bundle components cannot be selected.");
    }
    const selected = component.visible
      ? byKey.get(component.key)
      : { key: component.key, variantId: component.variantIds![0], quantity: component.min };
    byKey.delete(component.key);
    const units = selected?.quantity ?? 0;
    if (units < component.min || units > component.max) {
      throw new Error("Bundle component quantity is outside its limits.");
    }
    if (!selected) {
      continue;
    }
    const variant = byVariant.get(selected.variantId);
    if (
      !variant ||
      variant.productId !== component.productId ||
      !["simple", "variable"].includes(variant.productType) ||
      (component.variantIds && !component.variantIds.includes(variant.id)) ||
      variant.currency !== bundle.currency ||
      !Number.isSafeInteger(variant.unitAmount) ||
      variant.unitAmount < 0
    ) {
      throw new Error("Bundle component is unavailable.");
    }
    if (units === 0) {
      continue;
    }
    count += units;
    const gross = BigInt(variant.unitAmount) * BigInt(units);
    const discounted = component.pricedIndividually
      ? (gross * BigInt(10_000 - component.discountBps) + 5000n) / 10_000n
      : 0n;
    amount += discounted;
    const totalUnits = units * bundleQuantity;
    stock.set(variant.id, (stock.get(variant.id) ?? 0) + totalUnits);
    components.push({
      key: component.key,
      variantId: variant.id,
      quantity: totalUnits,
      amount: safeAmount(discounted * BigInt(bundleQuantity)),
    });
  }
  if (byKey.size || count < (bundle.minItems ?? 0) || count > (bundle.maxItems ?? 100_000)) {
    throw new Error("Bundle selections exceed the configured limits.");
  }
  return {
    currency: bundle.currency,
    amount: safeAmount(amount * BigInt(bundleQuantity)),
    components,
    stock: Array.from(stock, ([variantId, quantity]) => ({ variantId, quantity })),
  };
}

function safeAmount(value: bigint) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Bundle price is too large.");
  }
  return Number(value);
}

/**
 * Construct the parent and child amounts needed by a future checkout integration.
 * Amounts are line totals in minor units, so discounted lines need not divide
 * evenly into unit prices. This plan does not reserve stock or create an order.
 */
export function createProductBundleOrderPlan(
  definition: unknown,
  selection: unknown,
  variants: ReadonlyArray<BundleVariant>,
  bundleQuantity: number,
) {
  const bundle = productBundleSchema.parse(definition);
  const resolved = resolveProductBundle(bundle, selection, variants, bundleQuantity);
  const parentAmount = safeAmount(BigInt(bundle.baseAmount) * BigInt(bundleQuantity));
  const visibility = new Map(
    bundle.components.map((component) => [component.key, component.visible]),
  );
  return {
    currency: resolved.currency,
    parent: { quantity: bundleQuantity, amount: parentAmount },
    children: resolved.components.map(({ key, variantId, quantity, amount }) => ({
      key,
      variantId,
      quantity,
      amount,
      visible: visibility.get(key) === true,
    })),
    stock: resolved.stock,
    amount: resolved.amount,
  };
}

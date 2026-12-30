import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, publicContext, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { CartItem, CheckoutDestination, CommerceValidationExtension } from "tancommerce";
import { evaluateQuantityRules, individualQuantityRule, preferredCategoryRule } from "./rules.ts";
import type { OrderQuantityRule, QuantityRule } from "./rules.ts";
import { minMaxQuantityDefinition } from "./definition.ts";
import { minMaxProductCsvExtension } from "./product-csv.ts";

export function minMaxQuantityCms() {
  return definePlugin({
    definition: minMaxQuantityDefinition,
    runtime: {
      ops: [
        defineOp({
          name: "tancommerceGetQuantityRule",
          method: "GET",
          access: "public",
          description: "Read the quantity constraints for a public variant.",
          input: z.strictObject({ variantId: z.string().min(1).max(200) }),
          async run(input) {
            const { variantId } = z.object({ variantId: z.string().min(1).max(200) }).parse(input);
            const { rules } = await loadQuantityConfig();
            const rule = await readPublicQuantityRule(variantId, rules);
            if (rule === undefined) {
              throw new CmsError("Product variant not found.", "NOT_FOUND");
            }
            return rule;
          },
        }),
        defineOp({
          name: "tancommerceGetQuantityRules",
          method: "GET",
          access: "public",
          description: "Read quantity constraints for a bounded set of public variants.",
          input: z.strictObject({
            variantIds: z.array(z.string().min(1).max(200)).max(100),
          }),
          async run(input) {
            const { variantIds } = z
              .object({ variantIds: z.array(z.string().min(1).max(200)).max(100) })
              .parse(input);
            const { rules } = await loadQuantityConfig();
            const ids = [...new Set(variantIds)];
            const result: Array<{
              variantId: string;
              rule: NonNullable<Awaited<ReturnType<typeof readPublicQuantityRule>>>;
            }> = [];
            for (let offset = 0; offset < ids.length; offset += 8) {
              const batch = await Promise.all(
                ids.slice(offset, offset + 8).map(async (variantId) => ({
                  variantId,
                  rule: await readPublicQuantityRule(variantId, rules),
                })),
              );
              for (const entry of batch) {
                if (entry.rule) {
                  result.push({ variantId: entry.variantId, rule: entry.rule });
                }
              }
            }
            return result;
          },
        }),
        defineOp({
          name: "tancommerceGetOrderQuantityRule",
          method: "GET",
          access: "public",
          description: "Read the public order item-count and merchandise-value limits.",
          input: z.strictObject({}),
          async run() {
            const { orderRule } = await loadQuantityConfig();
            const hasValueRule =
              orderRule.minValue !== undefined || orderRule.maxValue !== undefined;
            return orderRule.min !== undefined || orderRule.max !== undefined || hasValueRule
              ? {
                  min: orderRule.min ?? null,
                  max: orderRule.max ?? null,
                  ...(hasValueRule
                    ? {
                        minValue: orderRule.minValue ?? null,
                        maxValue: orderRule.maxValue ?? null,
                        currency: orderRule.currency,
                      }
                    : null),
                }
              : null;
          },
        }),
      ],
      eventHandlers: [],
      blockTypes: [],
      fieldTypes: [],
    },
  });
}

async function readPublicQuantityRule(variantId: string, rules: ReadonlyArray<QuantityRule>) {
  const context = publicContext();
  const variant = await getAs(
    systemContext("Resolve a public variant for quantity constraints", { mode: "live" }),
    {
      collection: "product_variant",
      id: variantId,
      populate: false,
    },
  );
  const productId = variant?.doc.product;
  const product =
    typeof productId === "string"
      ? await getAs(context, { collection: "product", id: productId, populate: false })
      : null;
  if (
    typeof productId !== "string" ||
    !variant?.doc.published ||
    variant.doc.isActive === false ||
    !product ||
    product.doc.productType === "external"
  ) {
    return undefined;
  }
  const variantRule = rules.find((entry) => entry.scope === "variant" && entry.id === variantId);
  const productRule = rules.find((entry) => entry.scope === "product" && entry.id === productId);
  const rule =
    individualQuantityRule(variantRule, productRule) ?? (!variantRule ? productRule : undefined);
  const hasEffectiveLimits = [rule?.min, rule?.max, rule?.step].some(
    (value) => value !== undefined,
  );
  const hasCombinedLimits =
    productRule?.combineVariations === true &&
    [productRule.min, productRule.max, productRule.step].some((value) => value !== undefined);
  const categoryConstraints = await loadPublicCategoryRules(productId, variantId, rules);
  return rule && (hasEffectiveLimits || hasCombinedLimits)
    ? {
        min: rule.min ?? null,
        max: rule.max ?? null,
        step: rule.step ?? null,
        ...(productRule?.combineVariations
          ? {
              combineVariations: true,
              ...(variantRule &&
              [variantRule.min, variantRule.max, variantRule.step].some(
                (value) => value !== undefined,
              )
                ? { individualVariationRule: true as const }
                : null),
              combinedProductRule: {
                min: productRule.min ?? null,
                max: productRule.max ?? null,
                step: productRule.step ?? null,
              },
            }
          : null),
        ...(categoryConstraints.categoryRules.length > 0 ? categoryConstraints : null),
      }
    : categoryConstraints.categoryRules.length > 0
      ? { min: null, max: null, step: null, ...categoryConstraints }
      : null;
}

const ruleSchema = z.object({
  scope: z.enum(["product", "variant", "category"]),
  targetId: z.string().min(1),
  min: z.int().nonnegative().nullish(),
  max: z.int().nonnegative().nullish(),
  step: z.int().nonnegative().nullish(),
  combineVariations: z.boolean().optional(),
  excludeFromOrderRules: z.boolean().optional(),
  excludeFromCategoryRules: z.boolean().optional(),
  excludeFromCategoryGroupRules: z.boolean().optional(),
});

const orderQuantitySchema = z.object({
  minOrderQuantity: z.int().nonnegative().nullish(),
  maxOrderQuantity: z.int().nonnegative().nullish(),
  minOrderValue: z.int().nonnegative().safe().nullish(),
  maxOrderValue: z.int().nonnegative().safe().nullish(),
  orderValueCurrency: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
  ),
});

function formatOrderValue(amount: number, currency?: string) {
  if (!currency) {
    return `${amount} minor units`;
  }
  try {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
    const fractionDigits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(amount / 10 ** fractionDigits);
  } catch {
    return `${amount} ${currency} minor units`;
  }
}

async function loadQuantityConfig(): Promise<{
  rules: Array<QuantityRule>;
  orderRule: OrderQuantityRule;
}> {
  const rules: Array<QuantityRule> = [];
  let orderRule: OrderQuantityRule = {};
  let ruleSetCount = 0;
  let cursor: string | undefined;
  do {
    const page = await listAs(systemContext("read quantity rules for checkout"), {
      collection: "quantity_rule",
      cursor,
      limit: 100,
      populate: false,
    });
    for (const record of page.items) {
      ruleSetCount += 1;
      if (ruleSetCount > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      const orderSettings = orderQuantitySchema.safeParse({
        minOrderQuantity: record.doc.minOrderQuantity,
        maxOrderQuantity: record.doc.maxOrderQuantity,
        minOrderValue: record.doc.minOrderValue,
        maxOrderValue: record.doc.maxOrderValue,
        orderValueCurrency: record.doc.orderValueCurrency,
      });
      if (!orderSettings.success) {
        throw new CmsError("Order quantity or value rules are invalid.", "INTERNAL");
      }
      const minOrderValue =
        orderSettings.data.minOrderValue && orderSettings.data.minOrderValue > 0
          ? orderSettings.data.minOrderValue
          : undefined;
      const maxOrderValue =
        orderSettings.data.maxOrderValue && orderSettings.data.maxOrderValue > 0
          ? orderSettings.data.maxOrderValue
          : undefined;
      const orderValueCurrency = orderSettings.data.orderValueCurrency || undefined;
      if (
        orderSettings.data.minOrderQuantity !== null &&
        orderSettings.data.minOrderQuantity !== undefined &&
        orderSettings.data.minOrderQuantity > 0 &&
        orderSettings.data.maxOrderQuantity !== null &&
        orderSettings.data.maxOrderQuantity !== undefined &&
        orderSettings.data.maxOrderQuantity > 0 &&
        orderSettings.data.minOrderQuantity > orderSettings.data.maxOrderQuantity
      ) {
        throw new CmsError("Order quantity rules are invalid.", "INTERNAL");
      }
      if (
        (minOrderValue !== undefined || maxOrderValue !== undefined) &&
        (!orderValueCurrency ||
          (minOrderValue !== undefined &&
            maxOrderValue !== undefined &&
            minOrderValue > maxOrderValue))
      ) {
        throw new CmsError("Order value rules are invalid.", "INTERNAL");
      }
      orderRule = {
        min:
          orderSettings.data.minOrderQuantity && orderSettings.data.minOrderQuantity > 0
            ? orderSettings.data.minOrderQuantity
            : undefined,
        max:
          orderSettings.data.maxOrderQuantity && orderSettings.data.maxOrderQuantity > 0
            ? orderSettings.data.maxOrderQuantity
            : undefined,
        ...(minOrderValue !== undefined ? { minValue: minOrderValue } : null),
        ...(maxOrderValue !== undefined ? { maxValue: maxOrderValue } : null),
        ...(minOrderValue !== undefined || maxOrderValue !== undefined
          ? { currency: orderValueCurrency }
          : null),
      };
      const entries = z.array(z.unknown()).parse(record.doc.rules ?? []);
      for (const entry of entries) {
        const parsed = ruleSchema.safeParse(entry);
        if (
          !parsed.success ||
          (parsed.data.scope !== "product" && parsed.data.combineVariations === true) ||
          (parsed.data.scope === "category" && parsed.data.excludeFromOrderRules === true) ||
          (parsed.data.scope !== "product" && parsed.data.excludeFromCategoryRules === true) ||
          (parsed.data.scope === "category" &&
            parsed.data.excludeFromCategoryGroupRules === true) ||
          (typeof parsed.data.min === "number" &&
            typeof parsed.data.max === "number" &&
            parsed.data.min > 0 &&
            parsed.data.max > 0 &&
            parsed.data.min > parsed.data.max)
        ) {
          throw new CmsError("A quantity rule is invalid.", "INTERNAL");
        }
        const { scope, targetId, min, max, step } = parsed.data;
        if (rules.some((rule) => rule.scope === scope && rule.id === targetId)) {
          throw new CmsError("Duplicate quantity rules are configured.", "INTERNAL");
        }
        if (scope === "product" && parsed.data.combineVariations === true) {
          const product = await getAs(systemContext("validate combined variation quantity rule"), {
            collection: "product",
            id: targetId,
            populate: false,
          });
          if (product?.doc.productType !== "variable") {
            throw new CmsError(
              "Combine variations quantity rules require a variable product.",
              "INTERNAL",
            );
          }
        }
        if (scope === "category") {
          const category = await getAs(systemContext("validate category quantity rule"), {
            collection: "product_category",
            id: targetId,
            populate: false,
          });
          if (!category) {
            throw new CmsError("A quantity rule references a missing category.", "INTERNAL");
          }
        }
        rules.push({
          scope,
          id: targetId,
          min: min || undefined,
          max: max || undefined,
          step: step || undefined,
          ...(scope === "product" && parsed.data.combineVariations
            ? { combineVariations: true }
            : null),
          ...(scope !== "category" && parsed.data.excludeFromOrderRules
            ? { excludeFromOrderRules: true }
            : null),
          ...(scope === "product" && parsed.data.excludeFromCategoryRules
            ? { excludeFromCategoryRules: true }
            : null),
          ...(scope !== "category" && parsed.data.excludeFromCategoryGroupRules
            ? { excludeFromCategoryGroupRules: true }
            : null),
        });
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  rules.sort((a, b) => `${a.scope}:${a.id}`.localeCompare(`${b.scope}:${b.id}`));
  return { rules, orderRule };
}

async function loadPublicCategoryRules(
  productId: string,
  variantId: string,
  rules: ReadonlyArray<QuantityRule>,
) {
  if (!rules.some((rule) => rule.scope === "category")) {
    return { categoryRules: [] };
  }
  const product = await getAs(
    systemContext("resolve public product category quantity constraints", { mode: "live" }),
    { collection: "product", id: productId, populate: false },
  );
  const categories = z.array(z.string().min(1)).safeParse(product?.doc.categories ?? []);
  if (!categories.success) {
    throw new CmsError("Product category assignments could not be read.", "INTERNAL");
  }
  const productRule = rules.find((rule) => rule.scope === "product" && rule.id === productId);
  const variantRule = rules.find((rule) => rule.scope === "variant" && rule.id === variantId);
  if (productRule?.excludeFromCategoryRules) {
    return { categoryRules: [] };
  }
  const categoryIds = new Set(categories.data);
  const publicCategories = new Set(
    (
      await Promise.all(
        [...categoryIds].map(async (categoryId) => {
          const category = await getAs(publicContext(), {
            collection: "product_category",
            id: categoryId,
            populate: false,
          });
          return category?.doc.published === true ? categoryId : null;
        }),
      )
    ).filter((categoryId) => categoryId !== null),
  );
  // Match checkout precedence across all assigned categories. Only disclose
  // published categories after choosing the effective rules.
  const applicable = rules.filter((rule) => rule.scope === "category" && categoryIds.has(rule.id));
  const minCategory = preferredCategoryRule(applicable, "min");
  const maxCategory = preferredCategoryRule(applicable, "max");
  const stepCategory = preferredCategoryRule(applicable, "step");
  const categoryRules = applicable.flatMap((rule) =>
    publicCategories.has(rule.id)
      ? [
          {
            categoryId: rule.id,
            min:
              minCategory?.id === rule.id &&
              productRule?.min === undefined &&
              variantRule?.min === undefined
                ? (rule.min ?? null)
                : null,
            max:
              maxCategory?.id === rule.id &&
              productRule?.max === undefined &&
              variantRule?.max === undefined
                ? (rule.max ?? null)
                : null,
            step:
              stepCategory?.id !== rule.id ||
              productRule?.step !== undefined ||
              variantRule?.step !== undefined ||
              productRule?.excludeFromCategoryGroupRules ||
              variantRule?.excludeFromCategoryGroupRules
                ? null
                : (rule.step ?? null),
          },
        ]
      : [],
  );
  return {
    categoryRules,
    ...(productRule?.combineVariations &&
    categoryRules.some((rule) => rule.min !== null || rule.max !== null)
      ? { categoryBoundsCombined: true as const }
      : null),
  };
}

async function loadCategoriesByProduct(productIds: ReadonlyArray<string>) {
  const context = systemContext("resolve product categories for quantity rules", { mode: "live" });
  const categoriesByProduct: Record<string, Array<string>> = {};
  for (const productId of [...new Set(productIds)].sort()) {
    const product = await getAs(context, {
      collection: "product",
      id: productId,
      populate: false,
    });
    if (!product) {
      throw new CmsError("A cart product could not be read for quantity validation.", "INTERNAL");
    }
    const categories = z.array(z.string().min(1)).safeParse(product.doc.categories ?? []);
    if (!categories.success) {
      throw new CmsError("Product category assignments could not be read.", "INTERNAL");
    }
    categoriesByProduct[productId] = [...new Set(categories.data)].sort();
  }
  return categoriesByProduct;
}

/** Resolve each product line's tax-inclusive value before coupons using the host's tax policy. */
export type MinMaxOrderValueResolver = (input: {
  stage: "cart" | "checkout";
  request: Request;
  items: ReadonlyArray<Readonly<CartItem>>;
  checkoutDestination?: Readonly<CheckoutDestination>;
  billingDestination?: Readonly<CheckoutDestination>;
}) => Promise<ReadonlyArray<{ variantId: string; amount: number; currency: string }> | null>;

export function minMaxQuantity(
  options: {
    resolveOrderValue?: MinMaxOrderValueResolver;
  } = {},
): CommerceValidationExtension {
  return {
    id: "tancommerce-min-max-quantity",
    productCsv: minMaxProductCsvExtension(),
    async lockForCheckout(tx) {
      if (!tx.lockCollection) {
        throw new CmsError(
          "Quantity rules require collection locking for checkout.",
          "NOT_CONFIGURED",
        );
      }
      const before = await tx.queryDocuments({ collections: ["quantity_rule"], limit: 2 });
      if (before.items.length > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      const ids = before.items.map(({ id }) => id);
      await tx.getDocuments("quantity_rule", ids);
      const categoryIds = z
        .array(z.unknown())
        .parse(before.items[0]?.doc.rules ?? [])
        .flatMap((entry) => {
          const parsed = z
            .object({ scope: z.literal("category"), targetId: z.string().min(1) })
            .safeParse(entry);
          return parsed.success ? [parsed.data.targetId] : [];
        });
      await tx.getDocuments("product_category", [...new Set(categoryIds)]);
      await tx.lockCollection("quantity_rule");
      const after = await tx.queryDocuments({ collections: ["quantity_rule"], limit: 2 });
      if (after.items.length > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      if (after.items.some(({ id }) => !ids.includes(id))) {
        throw new CmsError("Quantity rules changed. Review your checkout again.", "CONFLICT", {
          reason: "QUOTE_CHANGED",
        });
      }
    },
    async validate({ stage, items, request, checkoutDestination, billingDestination }) {
      const configuration = await loadQuantityConfig();
      const hasValueLimits =
        configuration.orderRule.minValue !== undefined ||
        configuration.orderRule.maxValue !== undefined;
      const resolvedValues =
        hasValueLimits && options.resolveOrderValue
          ? await options.resolveOrderValue({
              stage,
              request,
              items: items.map((item) => ({ ...item })),
              checkoutDestination,
              billingDestination,
            })
          : null;
      const values = new Map<string, number>();
      if (resolvedValues && resolvedValues.length === items.length) {
        for (const row of resolvedValues) {
          const item = items.find(({ variantId }) => variantId === row.variantId);
          if (
            !item ||
            row.currency !== item.currency ||
            values.has(row.variantId) ||
            !Number.isSafeInteger(row.amount) ||
            row.amount < 0
          ) {
            values.clear();
            break;
          }
          values.set(row.variantId, row.amount);
        }
      }
      const categoriesByProduct: Record<string, Array<string>> = configuration.rules.some(
        (rule) => rule.scope === "category",
      )
        ? await loadCategoriesByProduct(items.map(({ productId }) => productId))
        : {};
      const issues = evaluateQuantityRules(
        configuration.rules,
        items.map((item) => ({
          ...item,
          orderValueAmount: values.get(item.variantId),
          categories: categoriesByProduct[item.productId] ?? [],
        })),
        stage,
        configuration.orderRule,
      ).map((issue) => ({
        ...issue,
        message:
          issue.scope === "category"
            ? issue.code === "MIN_QUANTITY"
              ? `Order at least ${issue.limit} of this item under the category rule.`
              : issue.code === "MAX_QUANTITY"
                ? `Order no more than ${issue.limit} of this item under the category rule.`
                : `Order this category's products in multiples of ${issue.limit} items.`
            : issue.scope === "order"
              ? issue.code === "MIN_QUANTITY"
                ? `Order at least ${issue.limit} eligible items.`
                : issue.code === "MAX_QUANTITY"
                  ? `Order no more than ${issue.limit} eligible items.`
                  : issue.code === "MIN_ORDER_VALUE"
                    ? `Order merchandise must be at least ${formatOrderValue(issue.limit ?? 0, issue.currency)}.`
                    : issue.code === "MAX_ORDER_VALUE"
                      ? `Order merchandise must be no more than ${formatOrderValue(issue.limit ?? 0, issue.currency)}.`
                      : "Order value limits cannot be checked for this cart currency."
              : issue.code === "MIN_QUANTITY"
                ? `Order at least ${issue.limit} of this item.`
                : issue.code === "MAX_QUANTITY"
                  ? `Order no more than ${issue.limit} of this item.`
                  : `Order this item in multiples of ${issue.limit}.`,
      }));
      return {
        version: JSON.stringify({
          configuration,
          categoriesByProduct,
          values: items.map(({ variantId }) => [variantId, values.get(variantId) ?? null]),
        }),
        issues,
      };
    },
  };
}

export { evaluateQuantityRules } from "./rules.ts";
export type { OrderQuantityRule, QuantityRule, QuantityIssue } from "./rules.ts";

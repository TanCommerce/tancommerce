export type QuantityRule = {
  scope: "product" | "variant" | "category";
  id: string;
  min?: number;
  max?: number;
  step?: number;
  combineVariations?: boolean;
  excludeFromOrderRules?: boolean;
  excludeFromCategoryRules?: boolean;
  excludeFromCategoryGroupRules?: boolean;
};

export type OrderQuantityRule = {
  min?: number;
  max?: number;
  minValue?: number;
  maxValue?: number;
  currency?: string;
};

/** Resolve each variation field independently when the parent is not combined. */
export function individualQuantityRule(variant?: QuantityRule, product?: QuantityRule) {
  if (!variant) {
    return product?.combineVariations ? undefined : product;
  }
  const parent = product?.combineVariations ? undefined : product;
  return {
    ...variant,
    min: variant.min ?? parent?.min,
    max: variant.max ?? parent?.max,
    step: variant.step ?? parent?.step,
  };
}

export function preferredCategoryRule(
  categories: ReadonlyArray<QuantityRule>,
  field: "min" | "max" | "step",
) {
  return categories.reduce<QuantityRule | undefined>((best, rule) => {
    const value = rule[field];
    const prior = best?.[field];
    if (value === undefined) {
      return best;
    }
    if (
      prior === undefined ||
      (field === "max" ? value > prior : value < prior) ||
      (value === prior && rule.id.localeCompare(best?.id ?? "") < 0)
    ) {
      return rule;
    }
    return best;
  }, undefined);
}

export type QuantityIssue = {
  code:
    | "MIN_QUANTITY"
    | "MAX_QUANTITY"
    | "QUANTITY_STEP"
    | "MIN_ORDER_VALUE"
    | "MAX_ORDER_VALUE"
    | "ORDER_VALUE_UNAVAILABLE";
  scope?: "product" | "category" | "order";
  productId: string;
  variantId: string;
  limit?: number;
  currency?: string;
  categoryId?: string;
};

export function evaluateQuantityRules(
  rules: ReadonlyArray<QuantityRule>,
  items: ReadonlyArray<{
    productId: string;
    variantId: string;
    quantity: number;
    unitAmount?: number;
    /** Server-resolved product value including tax, before discounts. */
    orderValueAmount?: number;
    currency?: string;
    categories?: ReadonlyArray<string>;
  }>,
  stage: "cart" | "checkout",
  orderRule: OrderQuantityRule = {},
): Array<QuantityIssue> {
  const combinedProducts = new Set<string>();
  const issues: Array<QuantityIssue> = [];
  const appendRuleIssues = (rule: QuantityRule, item: (typeof items)[number], quantity: number) => {
    const issue = (code: QuantityIssue["code"], limit: number): QuantityIssue => ({
      code,
      scope: "product",
      productId: item.productId,
      variantId: item.variantId,
      limit,
    });
    if (rule.max !== undefined && quantity > rule.max) {
      return issue("MAX_QUANTITY", rule.max);
    }
    if (stage === "checkout" && rule.min !== undefined && quantity < rule.min) {
      return issue("MIN_QUANTITY", rule.min);
    }
    if (rule.step !== undefined && quantity % rule.step !== 0) {
      return issue("QUANTITY_STEP", rule.step);
    }
    return null;
  };

  for (const item of items) {
    const variantRule = rules.find(
      (rule) => rule.scope === "variant" && rule.id === item.variantId,
    );
    const productRule = rules.find(
      (rule) => rule.scope === "product" && rule.id === item.productId,
    );

    if (productRule?.combineVariations && !combinedProducts.has(item.productId)) {
      combinedProducts.add(item.productId);
      const combinedQuantity = items
        .filter((entry) => entry.productId === item.productId)
        .reduce((total, entry) => total + entry.quantity, 0);
      const combinedIssue = appendRuleIssues(productRule, item, combinedQuantity);
      if (combinedIssue) {
        issues.push(combinedIssue);
      }
    }

    const individualRule = individualQuantityRule(variantRule, productRule);
    if (individualRule) {
      const individualIssue = appendRuleIssues(individualRule, item, item.quantity);
      if (individualIssue) {
        issues.push(individualIssue);
      }
    }
  }

  const categoryRules = rules.filter((rule) => rule.scope === "category");
  // Category bounds are inherited per product or variation. Multiple categories
  // use the lowest minimum and highest maximum. Category multiples also apply
  // to the combined quantity of eligible cart lines below.
  const combinedCategoryBounds = new Set<string>();
  for (const item of items) {
    const productRule = rules.find(
      (rule) => rule.scope === "product" && rule.id === item.productId,
    );
    const variantRule = rules.find(
      (rule) => rule.scope === "variant" && rule.id === item.variantId,
    );
    if (productRule?.excludeFromCategoryRules) {
      continue;
    }
    const applicable = categoryRules.filter((rule) => item.categories?.includes(rule.id));
    for (const field of ["min", "max"] as const) {
      if (variantRule?.[field] !== undefined || productRule?.[field] !== undefined) {
        continue;
      }
      const selected = preferredCategoryRule(applicable, field);
      if (!selected) {
        continue;
      }
      const combined =
        productRule?.combineVariations === true && variantRule?.[field] === undefined;
      const key = `${item.productId}:${field}`;
      if (combined && combinedCategoryBounds.has(key)) {
        continue;
      }
      if (combined) {
        combinedCategoryBounds.add(key);
      }
      const quantity = combined
        ? items
            .filter((entry) => entry.productId === item.productId)
            .reduce((sum, entry) => sum + entry.quantity, 0)
        : item.quantity;
      const limit = selected[field]!;
      if (
        (field === "min" && stage === "checkout" && quantity < limit) ||
        (field === "max" && quantity > limit)
      ) {
        issues.push({
          code: field === "min" ? "MIN_QUANTITY" : "MAX_QUANTITY",
          scope: "category",
          productId: item.productId,
          variantId: item.variantId,
          categoryId: selected.id,
          limit,
        });
      }
    }
  }
  for (const categoryRule of categoryRules) {
    if (categoryRule.step === undefined) {
      continue;
    }
    const matchingItems = items.filter((item) => {
      const productRule = rules.find(
        (rule) => rule.scope === "product" && rule.id === item.productId,
      );
      const variantRule = rules.find(
        (rule) => rule.scope === "variant" && rule.id === item.variantId,
      );
      if (
        productRule?.excludeFromCategoryRules ||
        productRule?.excludeFromCategoryGroupRules ||
        variantRule?.excludeFromCategoryGroupRules ||
        productRule?.step !== undefined ||
        variantRule?.step !== undefined
      ) {
        return false;
      }
      const applicable = categoryRules.filter((rule) => item.categories?.includes(rule.id));
      return preferredCategoryRule(applicable, "step")?.id === categoryRule.id;
    });
    const first = matchingItems[0];
    const total = matchingItems.reduce((sum, item) => sum + item.quantity, 0);
    if (first && total % categoryRule.step !== 0) {
      issues.push({
        code: "QUANTITY_STEP",
        scope: "category",
        productId: first.productId,
        variantId: first.variantId,
        categoryId: categoryRule.id,
        limit: categoryRule.step,
      });
    }
  }

  const excludedProducts = new Set(
    rules.flatMap((rule) =>
      rule.scope === "product" && rule.excludeFromOrderRules ? [rule.id] : [],
    ),
  );
  const excludedVariants = new Set(
    rules.flatMap((rule) =>
      rule.scope === "variant" && rule.excludeFromOrderRules ? [rule.id] : [],
    ),
  );
  const includedItems = items.filter(
    (item) => !excludedProducts.has(item.productId) && !excludedVariants.has(item.variantId),
  );
  const totalOrderQuantity = includedItems.reduce((total, item) => total + item.quantity, 0);
  const orderContext = includedItems[0];
  if (orderContext) {
    const orderIssue = (code: QuantityIssue["code"], limit: number): QuantityIssue => ({
      code,
      scope: "order",
      productId: orderContext.productId,
      variantId: orderContext.variantId,
      limit,
    });
    if (orderRule.max !== undefined && totalOrderQuantity > orderRule.max) {
      issues.push(orderIssue("MAX_QUANTITY", orderRule.max));
    } else if (
      stage === "checkout" &&
      orderRule.min !== undefined &&
      totalOrderQuantity < orderRule.min
    ) {
      issues.push(orderIssue("MIN_QUANTITY", orderRule.min));
    }

    if (orderRule.minValue !== undefined || orderRule.maxValue !== undefined) {
      const hasComparableAmounts =
        typeof orderRule.currency === "string" &&
        /^[A-Z]{3}$/.test(orderRule.currency) &&
        (orderRule.minValue === undefined ||
          (Number.isSafeInteger(orderRule.minValue) && orderRule.minValue >= 0)) &&
        (orderRule.maxValue === undefined ||
          (Number.isSafeInteger(orderRule.maxValue) && orderRule.maxValue >= 0)) &&
        includedItems.every(
          (item) =>
            Number.isSafeInteger(item.orderValueAmount) &&
            (item.orderValueAmount ?? -1) >= 0 &&
            item.currency === orderRule.currency &&
            Number.isSafeInteger(item.quantity) &&
            item.quantity > 0,
        );
      const totalOrderValue = hasComparableAmounts
        ? includedItems.reduce((total, item) => total + BigInt(item.orderValueAmount ?? 0), 0n)
        : null;
      if (totalOrderValue === null || totalOrderValue > BigInt(Number.MAX_SAFE_INTEGER)) {
        issues.push({
          code: "ORDER_VALUE_UNAVAILABLE",
          scope: "order",
          productId: orderContext.productId,
          variantId: orderContext.variantId,
          currency: orderRule.currency,
        });
      } else if (orderRule.maxValue !== undefined && totalOrderValue > BigInt(orderRule.maxValue)) {
        issues.push({
          ...orderIssue("MAX_ORDER_VALUE", orderRule.maxValue),
          currency: orderRule.currency,
        });
      } else if (
        stage === "checkout" &&
        orderRule.minValue !== undefined &&
        totalOrderValue < BigInt(orderRule.minValue)
      ) {
        issues.push({
          ...orderIssue("MIN_ORDER_VALUE", orderRule.minValue),
          currency: orderRule.currency,
        });
      }
    }
  }

  return issues;
}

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

    const individualRule =
      variantRule ?? (productRule?.combineVariations ? undefined : productRule);
    if (individualRule) {
      const individualIssue = appendRuleIssues(individualRule, item, item.quantity);
      if (individualIssue) {
        issues.push(individualIssue);
      }
    }
  }

  const categoryRules = rules.filter((rule) => rule.scope === "category");
  for (const categoryRule of categoryRules) {
    const categoryItems = items.flatMap((item) => {
      if (!item.categories?.includes(categoryRule.id)) {
        return [];
      }
      const productRule = rules.find(
        (rule) => rule.scope === "product" && rule.id === item.productId,
      );
      return productRule?.excludeFromCategoryRules === true ? [] : [item];
    });
    const ruleIssue = (
      code: QuantityIssue["code"],
      limit: number,
      matchingItems: ReadonlyArray<(typeof items)[number]>,
    ): QuantityIssue | null => {
      const categoryContext = matchingItems[0];
      if (!categoryContext) {
        return null;
      }
      const total = matchingItems.reduce((sum, item) => sum + item.quantity, 0);
      const issue: QuantityIssue = {
        code,
        scope: "category",
        productId: categoryContext.productId,
        variantId: categoryContext.variantId,
        limit,
        categoryId: categoryRule.id,
      };
      if (
        (code === "MAX_QUANTITY" && total > limit) ||
        (code === "MIN_QUANTITY" && stage === "checkout" && total < limit) ||
        (code === "QUANTITY_STEP" && total % limit !== 0)
      ) {
        return issue;
      }
      return null;
    };
    const matchingQuantityType = (type: "min" | "max" | "step") =>
      categoryItems.flatMap((item) => {
        const variantRule = rules.find(
          (rule) => rule.scope === "variant" && rule.id === item.variantId,
        );
        const productRule = rules.find(
          (rule) => rule.scope === "product" && rule.id === item.productId,
        );
        const hasProductLimit =
          variantRule?.[type] !== undefined || productRule?.[type] !== undefined;
        const excludedFromGroupOf =
          type === "step" && productRule?.excludeFromCategoryGroupRules === true;
        return !hasProductLimit && !excludedFromGroupOf ? [item] : [];
      });
    const maxItems = matchingQuantityType("max");
    const minItems = matchingQuantityType("min");
    const stepItems = matchingQuantityType("step");
    const maxIssue =
      categoryRule.max === undefined ? null : ruleIssue("MAX_QUANTITY", categoryRule.max, maxItems);
    const minIssue =
      categoryRule.min === undefined || stage !== "checkout"
        ? null
        : ruleIssue("MIN_QUANTITY", categoryRule.min, minItems);
    const stepIssue =
      categoryRule.step === undefined
        ? null
        : ruleIssue("QUANTITY_STEP", categoryRule.step, stepItems);
    const categoryIssue = maxIssue ?? minIssue ?? stepIssue;
    if (categoryIssue) {
      issues.push(categoryIssue);
    }
  }

  const excludedProducts = new Set(
    rules.flatMap((rule) =>
      rule.scope === "product" && rule.excludeFromOrderRules ? [rule.id] : [],
    ),
  );
  const includedItems = items.filter((item) => !excludedProducts.has(item.productId));
  const totalOrderQuantity = includedItems.reduce((total, item) => total + item.quantity, 0);
  const orderContext = includedItems[0] ?? items[0];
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

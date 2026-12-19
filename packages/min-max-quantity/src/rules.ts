export type QuantityRule = {
  scope: "product" | "variant";
  id: string;
  min?: number;
  max?: number;
  step?: number;
  combineVariations?: boolean;
  excludeFromOrderRules?: boolean;
};

export type OrderQuantityRule = {
  min?: number;
  max?: number;
};

export type QuantityIssue = {
  code: "MIN_QUANTITY" | "MAX_QUANTITY" | "QUANTITY_STEP";
  scope?: "product" | "order";
  productId: string;
  variantId: string;
  limit: number;
};

export function evaluateQuantityRules(
  rules: ReadonlyArray<QuantityRule>,
  items: ReadonlyArray<{ productId: string; variantId: string; quantity: number }>,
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
  }

  return issues;
}

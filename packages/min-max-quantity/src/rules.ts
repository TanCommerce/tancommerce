export type QuantityRule = {
  scope: "product" | "variant";
  id: string;
  min?: number;
  max?: number;
  step?: number;
};

export type QuantityIssue = {
  code: "MIN_QUANTITY" | "MAX_QUANTITY" | "QUANTITY_STEP";
  productId: string;
  variantId: string;
  limit: number;
};

export function evaluateQuantityRules(
  rules: ReadonlyArray<QuantityRule>,
  items: ReadonlyArray<{ productId: string; variantId: string; quantity: number }>,
  stage: "cart" | "checkout",
): Array<QuantityIssue> {
  return items.flatMap((item) => {
    const rule =
      rules.find((r) => r.scope === "variant" && r.id === item.variantId) ??
      rules.find((r) => r.scope === "product" && r.id === item.productId);
    if (!rule) {
      return [];
    }
    const issue = (code: QuantityIssue["code"], limit: number) => ({
      code,
      productId: item.productId,
      variantId: item.variantId,
      limit,
    });
    if (rule.max !== undefined && item.quantity > rule.max) {
      return [issue("MAX_QUANTITY", rule.max)];
    }
    if (stage === "checkout" && rule.min !== undefined && item.quantity < rule.min) {
      return [issue("MIN_QUANTITY", rule.min)];
    }
    if (rule.step !== undefined && item.quantity % rule.step !== 0) {
      return [issue("QUANTITY_STEP", rule.step)];
    }
    return [];
  });
}

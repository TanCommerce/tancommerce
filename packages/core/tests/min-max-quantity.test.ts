import { describe, expect, it } from "vite-plus/test";
import { evaluateQuantityRules } from "../../min-max-quantity/src/rules.ts";

describe("quantity rules", () => {
  it("applies variant overrides and reports product minimums at checkout", () => {
    const rules = [
      { scope: "product" as const, id: "mug", min: 6, max: 24, step: 6 },
      { scope: "variant" as const, id: "sand", min: 2, max: 4, step: 2 },
    ];
    const items = [{ productId: "mug", variantId: "sand", quantity: 2 }];
    expect(evaluateQuantityRules(rules, items, "checkout")).toEqual([]);
    expect(
      evaluateQuantityRules(rules, [{ ...items[0], variantId: "slate" }], "checkout"),
    ).toMatchObject([{ code: "MIN_QUANTITY", variantId: "slate", limit: 6 }]);
    expect(evaluateQuantityRules(rules, [{ ...items[0], quantity: 5 }], "cart")).toMatchObject([
      { code: "MAX_QUANTITY", variantId: "sand", limit: 4 },
    ]);
    expect(evaluateQuantityRules(rules, [{ ...items[0], quantity: 3 }], "cart")).toMatchObject([
      { code: "QUANTITY_STEP", variantId: "sand", limit: 2 },
    ]);
    expect(evaluateQuantityRules(rules, [], "checkout")).toEqual([]);
  });
});

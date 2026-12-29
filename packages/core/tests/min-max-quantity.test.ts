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

  it("applies combined product rules to the total quantity across variations", () => {
    const rules = [
      { scope: "product" as const, id: "shirt", min: 5, max: 5, step: 5, combineVariations: true },
    ];
    const variations = [
      { productId: "shirt", variantId: "red", quantity: 2 },
      { productId: "shirt", variantId: "blue", quantity: 3 },
    ];

    expect(evaluateQuantityRules(rules, variations, "checkout")).toEqual([]);
    expect(
      evaluateQuantityRules(
        rules,
        [
          { productId: "shirt", variantId: "red", quantity: 2 },
          { productId: "shirt", variantId: "blue", quantity: 2 },
        ],
        "cart",
      ),
    ).toMatchObject([{ code: "QUANTITY_STEP", productId: "shirt", limit: 5 }]);
    expect(
      evaluateQuantityRules(
        rules,
        [
          { productId: "shirt", variantId: "red", quantity: 2 },
          { productId: "shirt", variantId: "blue", quantity: 1 },
        ],
        "checkout",
      ),
    ).toMatchObject([{ code: "MIN_QUANTITY", productId: "shirt", limit: 5 }]);
    expect(
      evaluateQuantityRules(
        rules,
        [
          { productId: "shirt", variantId: "red", quantity: 3 },
          { productId: "shirt", variantId: "blue", quantity: 3 },
        ],
        "cart",
      ),
    ).toMatchObject([{ code: "MAX_QUANTITY", productId: "shirt", limit: 5 }]);
  });

  it("keeps parent rules per variation unless combining is explicitly enabled", () => {
    const items = [
      { productId: "shirt", variantId: "red", quantity: 4 },
      { productId: "shirt", variantId: "blue", quantity: 4 },
    ];

    expect(
      evaluateQuantityRules([{ scope: "product", id: "shirt", max: 4 }], items, "cart"),
    ).toEqual([]);
    expect(
      evaluateQuantityRules(
        [{ scope: "product", id: "shirt", max: 4, combineVariations: true }],
        items,
        "cart",
      ),
    ).toMatchObject([{ code: "MAX_QUANTITY", productId: "shirt", limit: 4 }]);
  });

  it("enforces order item-count limits while excluding selected products", () => {
    const rules = [
      {
        scope: "product" as const,
        id: "gift-wrap",
        max: 5,
        excludeFromOrderRules: true,
      },
    ];
    const items = [
      { productId: "shirt", variantId: "red", quantity: 2 },
      { productId: "shirt", variantId: "blue", quantity: 1 },
      { productId: "gift-wrap", variantId: "wrap", quantity: 4 },
    ];

    expect(evaluateQuantityRules(rules, items, "cart", { max: 2 })).toMatchObject([
      { code: "MAX_QUANTITY", scope: "order", limit: 2 },
    ]);
    expect(evaluateQuantityRules(rules, items, "checkout", { min: 3, max: 4 })).toEqual([]);
    expect(evaluateQuantityRules(rules, items.slice(0, 1), "checkout", { min: 3 })).toMatchObject([
      { code: "MIN_QUANTITY", scope: "order", limit: 3 },
    ]);
    expect(
      evaluateQuantityRules(
        [{ ...rules[0], max: 3 }],
        [{ productId: "gift-wrap", variantId: "wrap", quantity: 6 }],
        "cart",
        { max: 3 },
      ),
    ).toMatchObject([{ code: "MAX_QUANTITY", scope: "product", productId: "gift-wrap" }]);
  });

  it("enforces order merchandise-value bounds in the configured currency and honors exclusions", () => {
    const rules = [
      {
        scope: "product" as const,
        id: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ];
    const items = [
      {
        productId: "shirt",
        variantId: "shirt-red",
        quantity: 2,
        unitAmount: 2500,
        orderValueAmount: 5500,
        currency: "USD",
      },
      {
        productId: "mug",
        variantId: "mug-white",
        quantity: 1,
        unitAmount: 1000,
        orderValueAmount: 1100,
        currency: "USD",
      },
      {
        productId: "gift-wrap",
        variantId: "wrap",
        quantity: 1,
        unitAmount: 9000,
        orderValueAmount: 9900,
        currency: "USD",
      },
    ];
    const orderRule = { minValue: 6600, maxValue: 6600, currency: "USD" };

    expect(evaluateQuantityRules(rules, items, "checkout", orderRule)).toEqual([]);
    expect(evaluateQuantityRules(rules, items.slice(0, 1), "cart", orderRule)).toEqual([]);
    expect(evaluateQuantityRules(rules, items.slice(0, 1), "checkout", orderRule)).toMatchObject([
      { code: "MIN_ORDER_VALUE", scope: "order", limit: 6600, currency: "USD" },
    ]);
    expect(
      evaluateQuantityRules(
        rules,
        [...items, { ...items[1], variantId: "mug-black" }],
        "cart",
        orderRule,
      ),
    ).toMatchObject([{ code: "MAX_ORDER_VALUE", scope: "order", limit: 6600, currency: "USD" }]);
    expect(
      evaluateQuantityRules(
        rules,
        [{ ...items[0], orderValueAmount: undefined }],
        "checkout",
        orderRule,
      ),
    ).toMatchObject([{ code: "ORDER_VALUE_UNAVAILABLE", scope: "order" }]);
    expect(
      evaluateQuantityRules(rules, [{ ...items[0], currency: "EUR" }], "checkout", orderRule),
    ).toMatchObject([{ code: "ORDER_VALUE_UNAVAILABLE", scope: "order" }]);
    expect(
      evaluateQuantityRules(
        [],
        [
          {
            productId: "bulk",
            variantId: "bulk-variant",
            quantity: 2,
            unitAmount: Number.MAX_SAFE_INTEGER,
            orderValueAmount: Number.MAX_SAFE_INTEGER + 1,
            currency: "USD",
          },
        ],
        "checkout",
        { minValue: 1, currency: "USD" },
      ),
    ).toMatchObject([{ code: "ORDER_VALUE_UNAVAILABLE", scope: "order" }]);
  });

  it("aggregates category rules across assigned products and applies matching product overrides", () => {
    const rules = [
      { scope: "category" as const, id: "drinks", min: 3, max: 6, step: 3 },
      { scope: "product" as const, id: "tea", min: 1 },
    ];
    const items = [
      { productId: "tea", variantId: "green", quantity: 2, categories: ["drinks"] },
      { productId: "coffee", variantId: "dark", quantity: 3, categories: ["drinks"] },
    ];

    expect(evaluateQuantityRules(rules, items, "cart")).toMatchObject([
      { code: "QUANTITY_STEP", scope: "category", categoryId: "drinks", limit: 3 },
    ]);
    expect(evaluateQuantityRules(rules, items, "checkout")).toMatchObject([
      { code: "QUANTITY_STEP", scope: "category", categoryId: "drinks", limit: 3 },
    ]);
    expect(
      evaluateQuantityRules(rules, [{ ...items[0] }, { ...items[1], quantity: 5 }], "cart"),
    ).toMatchObject([{ code: "MAX_QUANTITY", scope: "category", categoryId: "drinks", limit: 6 }]);
    expect(
      evaluateQuantityRules(
        [{ scope: "category", id: "drinks", min: 3 }],
        [
          { ...items[0], quantity: 2 },
          { ...items[1], quantity: 2, categories: ["drinks", "featured"] },
        ],
        "checkout",
      ),
    ).toEqual([]);
    expect(
      evaluateQuantityRules(
        [
          { scope: "category", id: "drinks", max: 4 },
          { scope: "category", id: "featured", max: 2 },
        ],
        [
          { ...items[0], quantity: 3, categories: ["drinks", "featured"] },
          { ...items[1], quantity: 2 },
        ],
        "cart",
      ),
    ).toMatchObject([
      { code: "MAX_QUANTITY", scope: "category", categoryId: "drinks", limit: 4 },
      { code: "MAX_QUANTITY", scope: "category", categoryId: "featured", limit: 2 },
    ]);
  });

  it("excludes products from all category rules while retaining product rules", () => {
    const rules = [
      { scope: "category" as const, id: "drinks", min: 4, max: 5 },
      {
        scope: "product" as const,
        id: "tea",
        max: 2,
        excludeFromCategoryRules: true,
      },
    ];
    const items = [
      { productId: "tea", variantId: "green", quantity: 3, categories: ["drinks"] },
      { productId: "coffee", variantId: "dark", quantity: 2, categories: ["drinks"] },
    ];

    expect(evaluateQuantityRules(rules, items, "cart")).toMatchObject([
      { code: "MAX_QUANTITY", scope: "product", productId: "tea", limit: 2 },
    ]);
    expect(evaluateQuantityRules(rules, items, "checkout")).toMatchObject([
      { code: "MAX_QUANTITY", scope: "product", productId: "tea", limit: 2 },
      { code: "MIN_QUANTITY", scope: "category", categoryId: "drinks", limit: 4 },
    ]);
    expect(
      evaluateQuantityRules(
        rules,
        items.map((item) => ({ ...item, quantity: 2 })),
        "checkout",
      ),
    ).toMatchObject([{ code: "MIN_QUANTITY", scope: "category", categoryId: "drinks", limit: 4 }]);
  });

  it("applies category rules to directly assigned category IDs only", () => {
    expect(
      evaluateQuantityRules(
        [{ scope: "category", id: "parent-category", min: 2 }],
        [
          {
            productId: "tea",
            variantId: "green",
            quantity: 1,
            categories: ["child-category"],
          },
        ],
        "checkout",
      ),
    ).toEqual([]);
  });
});

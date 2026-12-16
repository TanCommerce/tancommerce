import { expect, it } from "vite-plus/test";
import {
  calculateFlatRateShippingAmount,
  flatRateShippingClassSettingsSchema,
} from "../src/shipping-class-cost.ts";

const classes = [
  { shippingClassId: "heavy", amountMinor: 1000 },
  { shippingClassId: "small", amountMinor: 100 },
];

it("charges the base, each distinct class, and one no-class cost", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateAmountMinor: 500,
    flatRateNoClassAmountMinor: 200,
    flatRateClassCosts: classes,
  });

  expect(calculateFlatRateShippingAmount(settings, ["heavy", "small", "heavy", undefined])).toBe(
    1800,
  );
});

it("charges only the highest class cost in per-order mode", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateAmountMinor: 500,
    flatRateNoClassAmountMinor: 200,
    flatRateClassCalculation: "order",
    flatRateClassCosts: classes,
  });

  expect(calculateFlatRateShippingAmount(settings, ["heavy", "small", undefined])).toBe(1500);
  expect(calculateFlatRateShippingAmount(settings, [undefined, undefined])).toBe(700);
});

it("rejects duplicate class rates and reports amounts that overflow safe minor units", () => {
  expect(
    flatRateShippingClassSettingsSchema.safeParse({
      flatRateClassCosts: [
        { shippingClassId: "heavy", amountMinor: 100 },
        { shippingClassId: "heavy", amountMinor: 200 },
      ],
    }).success,
  ).toBe(false);

  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateAmountMinor: Number.MAX_SAFE_INTEGER,
    flatRateNoClassAmountMinor: 1,
  });
  expect(calculateFlatRateShippingAmount(settings, [undefined])).toBeNull();
});

it("calculates quantity, percentage, class, and no-class formulas from server-priced lines", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateCostExpression: '10 + [fee percent="10"]',
    flatRateNoClassCostExpression: '[fee percent="10" min_fee="2"]',
    flatRateClassCalculation: "class",
    flatRateClassCosts: [
      { shippingClassId: "heavy", expression: "1 + [qty]" },
      { shippingClassId: "small", expression: '1 + [fee percent="10"]' },
    ],
  });

  const amount = calculateFlatRateShippingAmount(settings, ["heavy", "small", undefined], {
    currency: "USD",
    lines: [
      { shippingClassId: "heavy", quantity: 2, lineSubtotal: 2000 },
      { shippingClassId: "small", quantity: 1, lineSubtotal: 1000 },
      { quantity: 1, lineSubtotal: 2000 },
    ],
  });

  // Base 10 + 10% of $50 = $15. Heavy $3, small $2, no-class $2.
  expect(amount).toBe(2200);
});

it("uses total package weight for the base formula and class-only weight for class formulas", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateCostExpression: "2 * [weight]",
    flatRateClassCalculation: "class",
    flatRateClassCosts: [
      { shippingClassId: "heavy", amountMinor: 0, expression: "[weight]" },
      { shippingClassId: "small", amountMinor: 0, expression: "[weight]" },
    ],
  });

  expect(
    calculateFlatRateShippingAmount(settings, ["heavy", "small"], {
      currency: "USD",
      lines: [
        { shippingClassId: "heavy", quantity: 2, lineSubtotal: 2000, weight: 1.5 },
        { shippingClassId: "small", quantity: 1, lineSubtotal: 1000, weight: 2 },
      ],
    }),
  ).toBe(1500);
  expect(
    calculateFlatRateShippingAmount(settings, ["heavy", "small"], {
      currency: "USD",
      lines: [
        { shippingClassId: "heavy", quantity: 2, lineSubtotal: 2000 },
        { shippingClassId: "small", quantity: 1, lineSubtotal: 1000, weight: 2 },
      ],
    }),
  ).toBeNull();
});

it("uses the highest formula class in per-order mode and refuses unallocated discounts", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateClassCalculation: "order",
    flatRateClassCosts: [
      { shippingClassId: "heavy", expression: "2 * [qty]" },
      { shippingClassId: "small", expression: "1 + [qty]" },
    ],
  });
  const input = {
    currency: "USD",
    lines: [
      { shippingClassId: "heavy", quantity: 2, lineSubtotal: 4000 },
      { shippingClassId: "small", quantity: 1, lineSubtotal: 2000 },
    ],
  };

  expect(calculateFlatRateShippingAmount(settings, ["heavy", "small"], input)).toBe(400);
  expect(
    calculateFlatRateShippingAmount(settings, ["heavy", "small"], {
      ...input,
      lineCostsAvailable: false,
    }),
  ).toBe(400);

  const merchandiseCostRate = flatRateShippingClassSettingsSchema.parse({
    flatRateCostExpression: "[cost] * 0.1",
  });
  expect(
    calculateFlatRateShippingAmount(merchandiseCostRate, ["heavy", "small"], {
      ...input,
      lineCostsAvailable: false,
    }),
  ).toBeNull();
});

it("preserves the legacy fixed-cost schema and rejects conflicting formula settings", () => {
  expect(
    flatRateShippingClassSettingsSchema.parse({
      flatRateAmountMinor: 500,
      flatRateClassCosts: [{ shippingClassId: "heavy", amountMinor: 1000 }],
    }).flatRateClassCosts,
  ).toEqual([{ shippingClassId: "heavy", amountMinor: 1000 }]);

  expect(
    flatRateShippingClassSettingsSchema.safeParse({
      flatRateAmountMinor: 100,
      flatRateCostExpression: "2 * [qty]",
    }).success,
  ).toBe(false);
  expect(
    flatRateShippingClassSettingsSchema.safeParse({
      flatRateClassCosts: [{ shippingClassId: "heavy" }],
    }).success,
  ).toBe(false);
});

it("fails closed if a weight formula has no server-resolved product weights", () => {
  const settings = flatRateShippingClassSettingsSchema.parse({
    flatRateCostExpression: "2 * [weight]",
  });
  expect(
    calculateFlatRateShippingAmount(settings, [undefined], {
      currency: "USD",
      lines: [{ quantity: 1, lineSubtotal: 2300 }],
    }),
  ).toBeNull();
});

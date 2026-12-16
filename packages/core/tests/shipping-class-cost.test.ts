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

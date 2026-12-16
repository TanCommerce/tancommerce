import { z } from "zod";
import {
  evaluateShippingCostExpression,
  shippingCostExpressionUsesMerchandiseCost,
} from "./shipping-cost-expression.ts";

const safeMinorAmount = z.int().nonnegative().safe();
export const optionalShippingCostExpressionSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).max(512).optional(),
);

export const shippingClassCostSchema = z
  .strictObject({
    shippingClassId: z.string().trim().min(1).max(200),
    amountMinor: safeMinorAmount.optional(),
    expression: optionalShippingCostExpressionSchema,
  })
  .superRefine((cost, context) => {
    if (cost.amountMinor === undefined && cost.expression === undefined) {
      context.addIssue({
        code: "custom",
        path: ["amountMinor"],
        message: "Enter a fixed shipping-class cost or a supported cost expression.",
      });
    }
    if (cost.amountMinor !== undefined && cost.amountMinor > 0 && cost.expression !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["expression"],
        message: "Use either a fixed shipping-class cost or a cost expression.",
      });
    }
  });

export const flatRateShippingClassSettingsSchema = z
  .strictObject({
    flatRateAmountMinor: safeMinorAmount.default(0),
    flatRateCostExpression: optionalShippingCostExpressionSchema,
    flatRateNoClassAmountMinor: safeMinorAmount.default(0),
    flatRateNoClassCostExpression: optionalShippingCostExpressionSchema,
    flatRateClassCalculation: z.enum(["class", "order"]).default("class"),
    flatRateClassCosts: z.array(shippingClassCostSchema).default([]),
  })
  .superRefine((settings, context) => {
    if (settings.flatRateAmountMinor > 0 && settings.flatRateCostExpression !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["flatRateCostExpression"],
        message: "Use either a fixed flat-rate cost or a cost expression.",
      });
    }
    if (
      settings.flatRateNoClassAmountMinor > 0 &&
      settings.flatRateNoClassCostExpression !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["flatRateNoClassCostExpression"],
        message: "Use either a fixed no-class cost or a cost expression.",
      });
    }
    const seen = new Set<string>();
    for (const [index, cost] of settings.flatRateClassCosts.entries()) {
      if (seen.has(cost.shippingClassId)) {
        context.addIssue({
          code: "custom",
          path: ["flatRateClassCosts", index, "shippingClassId"],
          message: "Each shipping class can have only one flat-rate cost.",
        });
      }
      seen.add(cost.shippingClassId);
    }
  });

export type ShippingClassCost = z.infer<typeof shippingClassCostSchema>;
export type FlatRateShippingClassSettings = z.infer<typeof flatRateShippingClassSettingsSchema>;

export type FlatRateShippingLine = {
  shippingClassId?: string;
  quantity: number;
  /** Merchandise line amount after applicable line discounts, in minor units. */
  lineSubtotal: number;
  /** Per-item weight in the store's configured weight unit. */
  weight?: number;
};

function calculateConfiguredCost(input: {
  amountMinor: number;
  expression?: string;
  lines: ReadonlyArray<FlatRateShippingLine>;
  currency?: string;
  contextAvailable?: boolean;
  lineCostsAvailable?: boolean;
}): number | null {
  if (!input.expression) {
    return input.amountMinor;
  }
  if (!input.currency) {
    return null;
  }
  if (!input.contextAvailable) {
    return null;
  }
  if (
    input.lineCostsAvailable === false &&
    shippingCostExpressionUsesMerchandiseCost(input.expression)
  ) {
    return null;
  }
  let quantity = 0;
  let costMinor = 0n;
  let weight = 0;
  let weightAvailable = true;
  for (const line of input.lines) {
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 0 ||
      !Number.isSafeInteger(line.lineSubtotal) ||
      line.lineSubtotal < 0
    ) {
      return null;
    }
    quantity += line.quantity;
    costMinor += BigInt(line.lineSubtotal);
    if (line.quantity > 0 && line.weight === undefined) {
      weightAvailable = false;
    } else if (line.weight !== undefined) {
      if (!Number.isFinite(line.weight)) {
        return null;
      }
      weight += Math.max(0, line.weight) * line.quantity;
      if (!Number.isFinite(weight)) {
        return null;
      }
    }
  }
  if (!Number.isSafeInteger(quantity) || costMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return evaluateShippingCostExpression(input.expression, {
    quantity,
    costMinor: Number(costMinor),
    currency: input.currency,
    ...(weightAvailable ? { weight } : null),
  });
}

/** Apply fixed or formula-based flat-rate charges to a cart's shippable lines. */
export function calculateFlatRateShippingAmount(
  settings: FlatRateShippingClassSettings,
  shippingClassIds: ReadonlyArray<string | undefined>,
  input?: {
    lines: ReadonlyArray<FlatRateShippingLine>;
    currency: string;
    lineCostsAvailable?: boolean;
  },
): number | null {
  const lines = input?.lines ?? [];
  const currency = input?.currency;
  const base = calculateConfiguredCost({
    amountMinor: settings.flatRateAmountMinor,
    expression: settings.flatRateCostExpression,
    lines,
    currency,
    contextAvailable: input !== undefined,
    lineCostsAvailable: input?.lineCostsAvailable,
  });
  if (base === null) {
    return null;
  }

  const classes = new Set<string | null>(
    shippingClassIds.map((shippingClassId) => shippingClassId ?? null),
  );
  if (input) {
    const lineClasses = new Set<string | null>(lines.map((line) => line.shippingClassId ?? null));
    if (
      lineClasses.size !== classes.size ||
      [...lineClasses].some((shippingClassId) => !classes.has(shippingClassId))
    ) {
      return null;
    }
  }
  if (classes.size === 0) {
    return base;
  }

  const costsByClass = new Map(
    settings.flatRateClassCosts.map((cost) => [cost.shippingClassId, cost]),
  );
  const classCosts: Array<number> = [];
  for (const shippingClassId of classes) {
    const classLines = lines.filter((line) => (line.shippingClassId ?? null) === shippingClassId);
    const configuredCost =
      shippingClassId === null
        ? calculateConfiguredCost({
            amountMinor: settings.flatRateNoClassAmountMinor,
            expression: settings.flatRateNoClassCostExpression,
            lines: classLines,
            currency,
            contextAvailable: input !== undefined,
            lineCostsAvailable: input?.lineCostsAvailable,
          })
        : (() => {
            const cost = costsByClass.get(shippingClassId);
            return cost
              ? calculateConfiguredCost({
                  amountMinor: cost.amountMinor ?? 0,
                  expression: cost.expression,
                  lines: classLines,
                  currency,
                  contextAvailable: input !== undefined,
                  lineCostsAvailable: input?.lineCostsAvailable,
                })
              : 0;
          })();
    if (configuredCost === null) {
      return null;
    }
    classCosts.push(configuredCost);
  }
  const classTotal =
    settings.flatRateClassCalculation === "class"
      ? classCosts.reduce((total, cost) => total + BigInt(cost), 0n)
      : classCosts.reduce((highest, cost) => (BigInt(cost) > highest ? BigInt(cost) : highest), 0n);
  const total = BigInt(base) + classTotal;
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
}

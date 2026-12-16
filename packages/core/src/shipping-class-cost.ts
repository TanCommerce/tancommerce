import { z } from "zod";

const safeMinorAmount = z.int().nonnegative().safe();

export const shippingClassCostSchema = z.strictObject({
  shippingClassId: z.string().trim().min(1).max(200),
  amountMinor: safeMinorAmount,
});

export const flatRateShippingClassSettingsSchema = z
  .strictObject({
    flatRateAmountMinor: safeMinorAmount.default(0),
    flatRateNoClassAmountMinor: safeMinorAmount.default(0),
    flatRateClassCalculation: z.enum(["class", "order"]).default("class"),
    flatRateClassCosts: z.array(shippingClassCostSchema).default([]),
  })
  .superRefine((settings, context) => {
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

/** Apply fixed per-class charges to the distinct classes represented in a cart. */
export function calculateFlatRateShippingAmount(
  settings: FlatRateShippingClassSettings,
  shippingClassIds: ReadonlyArray<string | undefined>,
): number | null {
  const classes = new Set<string | null>(
    shippingClassIds.map((shippingClassId) => shippingClassId ?? null),
  );
  if (classes.size === 0) {
    return settings.flatRateAmountMinor;
  }

  const costsByClass = new Map(
    settings.flatRateClassCosts.map(({ shippingClassId, amountMinor }) => [
      shippingClassId,
      amountMinor,
    ]),
  );
  const classCosts = [...classes].map((shippingClassId) =>
    shippingClassId === null
      ? settings.flatRateNoClassAmountMinor
      : (costsByClass.get(shippingClassId) ?? 0),
  );
  const classTotal =
    settings.flatRateClassCalculation === "class"
      ? classCosts.reduce((total, cost) => total + BigInt(cost), 0n)
      : classCosts.reduce((highest, cost) => (BigInt(cost) > highest ? BigInt(cost) : highest), 0n);
  const total = BigInt(settings.flatRateAmountMinor) + classTotal;
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
}

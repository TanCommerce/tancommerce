import { storeDimensionUnits } from "./dimension-unit.ts";
import type { StoreDimensionUnit } from "./dimension-unit.ts";
import { storeWeightUnits } from "./weight-unit.ts";
import type { StoreWeightUnit } from "./weight-unit.ts";

export function convertDimension(value: string, from: StoreDimensionUnit, to: StoreDimensionUnit) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) {
    return undefined;
  }
  if (from === to) {
    return value;
  }
  const meters: Record<StoreDimensionUnit, number> = {
    m: 1,
    cm: 0.01,
    mm: 0.001,
    in: 0.0254,
    yd: 0.9144,
  };
  const converted = (Number(value) * meters[from]) / meters[to];
  if (!Number.isFinite(converted) || converted < 0 || converted >= 1e21) {
    return undefined;
  }
  const rounded = Number(converted.toFixed(6));
  if (converted > 0 && rounded === 0) {
    return undefined;
  }
  return rounded.toFixed(6).replace(/\.?0+$/, "") || "0";
}

export function convertWeight(value: string, from: StoreWeightUnit, to: StoreWeightUnit) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
    return undefined;
  }
  const kgFactors: Record<StoreWeightUnit, number> = {
    kg: 1,
    g: 0.001,
    lbs: 0.45359237,
    oz: 0.028349523125,
  };
  const converted = (Number(value) * kgFactors[from]) / kgFactors[to];
  if (!Number.isFinite(converted) || converted < 0 || converted >= 1e21) {
    return undefined;
  }
  const rounded = Number(converted.toFixed(6));
  if (converted > 0 && rounded === 0) {
    return undefined;
  }
  return rounded.toString();
}

export type ProductMeasurements = Partial<Record<"weight" | "length" | "width" | "height", string>>;
export type MeasurementUnits = { weight?: StoreWeightUnit; dimension?: StoreDimensionUnit };

/** Convert reviewed source values using the same rules as the product CSV importer. */
export function normalizeProductMeasurements(
  measurements: ProductMeasurements,
  source: MeasurementUnits,
  target: MeasurementUnits,
): ProductMeasurements | null {
  const result: ProductMeasurements = {};
  for (const [field, value] of Object.entries(measurements)) {
    if (
      (field !== "weight" && field !== "length" && field !== "width" && field !== "height") ||
      typeof value !== "string" ||
      (value !== "" && !/^\d{1,16}(?:\.\d{1,6})?$/.test(value))
    ) {
      return null;
    }
    if (!value) {
      result[field] = "";
      continue;
    }
    const [whole, fraction = ""] = value.split(".");
    if (BigInt(whole + fraction.padEnd(6, "0")) > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    if (
      field === "weight"
        ? !storeWeightUnits.some((unit) => unit === source.weight) ||
          !storeWeightUnits.some((unit) => unit === target.weight)
        : !storeDimensionUnits.some((unit) => unit === source.dimension) ||
          !storeDimensionUnits.some((unit) => unit === target.dimension)
    ) {
      return null;
    }
    const converted =
      field === "weight"
        ? source.weight && target.weight && convertWeight(value, source.weight, target.weight)
        : source.dimension &&
          target.dimension &&
          convertDimension(value, source.dimension, target.dimension);
    if (converted === undefined || !converted) {
      return null;
    }
    result[field] = converted;
  }
  return result;
}

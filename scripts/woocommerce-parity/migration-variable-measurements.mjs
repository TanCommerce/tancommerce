import { storeWeightUnits } from "../../packages/core/src/weight-unit.ts";
import { storeDimensionUnits } from "../../packages/core/src/dimension-unit.ts";
import { productMeasurements } from "./migration-product-measurements.mjs";

const axes = ["length", "width", "height"];

/** Require explicit source values for every row when a measurement is present. */
export function variableMeasurementColumns(source) {
  if (
    (source.weightUnit !== undefined && !storeWeightUnits.includes(source.weightUnit)) ||
    (source.dimensionUnit !== undefined && !storeDimensionUnits.includes(source.dimensionUnit))
  ) {
    throw new Error("invalid_measurement_units");
  }
  const rows = [...source.products, ...source.variations.map((row) => row.data)];
  return [
    ...(rows.some((row) => Object.hasOwn(row ?? {}, "weight")) ? [{ field: "weight" }] : []),
    ...(rows.some((row) => Object.hasOwn(row ?? {}, "dimensions"))
      ? axes.map((field) => ({ field }))
      : []),
  ];
}

export function variableMeasurements(row, source, columns) {
  if (!columns.length) {
    return undefined;
  }
  const values = productMeasurements(row, source, columns);
  if (!values) {
    throw new Error("invalid_measurements");
  }
  return Object.fromEntries(columns.map(({ field }) => [field, values[field]]));
}

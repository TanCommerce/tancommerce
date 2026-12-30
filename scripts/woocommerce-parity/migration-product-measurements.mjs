import { storeDimensionUnits } from "../../packages/core/src/dimension-unit.ts";
import { storeWeightUnits } from "../../packages/core/src/weight-unit.ts";

const axes = ["length", "width", "height"];

function measurement(value) {
  if (value === undefined || value === null || value === "") {
    return "";
  }
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,6})?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  const scaled = BigInt(whole + fraction.padEnd(6, "0"));
  return scaled <= BigInt(Number.MAX_SAFE_INTEGER) ? value : null;
}

/** Validate source measurements without inferring the store's units. */
export function productMeasurements(product, snapshot, columns = []) {
  const dimensions = product?.dimensions;
  if (
    dimensions !== null &&
    dimensions !== undefined &&
    (typeof dimensions !== "object" ||
      Array.isArray(dimensions) ||
      Object.keys(dimensions).some((key) => !axes.includes(key)))
  ) {
    return null;
  }
  if (columns.some(({ field }) => field === "weight") && !Object.hasOwn(product ?? {}, "weight")) {
    return null;
  }
  if (
    columns.some(({ field }) => axes.includes(field)) &&
    (!dimensions || axes.some((axis) => !Object.hasOwn(dimensions, axis)))
  ) {
    return null;
  }
  const weight = measurement(product?.weight);
  const values = Object.fromEntries(axes.map((axis) => [axis, measurement(dimensions?.[axis])]));
  if (
    weight === null ||
    Object.values(values).includes(null) ||
    (weight && !storeWeightUnits.includes(snapshot.weightUnit)) ||
    (Object.values(values).some(Boolean) && !storeDimensionUnits.includes(snapshot.dimensionUnit))
  ) {
    return null;
  }
  return { weight, ...values };
}

/** Only emit unit-bearing columns when the corresponding source has values. */
export function measurementColumns(snapshot) {
  const products = snapshot.products;
  const weight = products.some((product) => Boolean(product?.weight));
  const dimensions = products.some((product) =>
    axes.some((axis) => Boolean(product?.dimensions?.[axis])),
  );
  return [
    ...(weight && storeWeightUnits.includes(snapshot.weightUnit)
      ? [{ field: "weight", header: `Weight (${snapshot.weightUnit})` }]
      : []),
    ...(dimensions && storeDimensionUnits.includes(snapshot.dimensionUnit)
      ? axes.map((axis) => ({
          field: axis,
          header: `${axis[0].toUpperCase() + axis.slice(1)} (${snapshot.dimensionUnit})`,
        }))
      : []),
  ];
}

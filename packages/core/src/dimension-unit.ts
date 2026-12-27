import { z } from "zod";

export const storeDimensionUnits = ["m", "cm", "mm", "in", "yd"] as const;
export const storeDimensionUnitSchema = z.enum(storeDimensionUnits);
export type StoreDimensionUnit = z.infer<typeof storeDimensionUnitSchema>;
export const defaultStoreDimensionUnit: StoreDimensionUnit = "cm";

export const STORE_DIMENSION_UNIT_SETTING_ID = "dimension-unit";

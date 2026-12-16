import { z } from "zod";

/** Weight units supported by WooCommerce core's store measurement setting. */
export const storeWeightUnits = ["kg", "g", "lbs", "oz"] as const;
export const storeWeightUnitSchema = z.enum(storeWeightUnits);
export type StoreWeightUnit = z.infer<typeof storeWeightUnitSchema>;
export const defaultStoreWeightUnit: StoreWeightUnit = "lbs";

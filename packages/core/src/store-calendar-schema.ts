import { z } from "zod";

export const STORE_WEEK_START_SETTING_ID = "week-start";
export const STORE_WEEK_START_SETTING_KEY = "week_start";
export const defaultStoreWeekStartsOn = 1;

export const storeWeekStartsOnSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]);

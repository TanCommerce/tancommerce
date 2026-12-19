import { z } from "zod";

export const STORE_STOCK_HOLD_SETTING_ID = "stock-hold";
export const STORE_STOCK_HOLD_SETTING_KEY = "stock_hold";

const minute = 60_000;

export const stockHoldSettingsSchema = z.strictObject({
  holdStockMinutes: z.int().min(1),
});

export type StockHoldSettings = z.infer<typeof stockHoldSettingsSchema>;

export const defaultStockHoldSettings: StockHoldSettings = { holdStockMinutes: 60 };

export function canRepresentStockHoldExpiry(holdStockMinutes: number, now = Date.now()) {
  const expiresAt = now + holdStockMinutes * minute;
  return Number.isSafeInteger(expiresAt) && Number.isFinite(new Date(expiresAt).getTime());
}

export function parseStockHoldSettingsJson(value: unknown): StockHoldSettings | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const parsed = stockHoldSettingsSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

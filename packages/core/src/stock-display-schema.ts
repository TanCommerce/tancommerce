import { z } from "zod";

export const STORE_STOCK_DISPLAY_SETTING_ID = "stock-display";
export const STORE_STOCK_DISPLAY_SETTING_KEY = "stock_display";

export const stockDisplayFormatSchema = z.enum(["always", "low_amount", "no_amount"]);

export const stockDisplaySettingsSchema = z.strictObject({
  hideOutOfStock: z.boolean(),
  stockDisplayFormat: stockDisplayFormatSchema,
  lowStockThreshold: z.int().nonnegative().safe(),
});

export type StockDisplaySettings = z.infer<typeof stockDisplaySettingsSchema>;

export const defaultStockDisplaySettings: StockDisplaySettings = {
  hideOutOfStock: false,
  stockDisplayFormat: "always",
  lowStockThreshold: 2,
};

export function parseStockDisplaySettingsJson(value: unknown): StockDisplaySettings | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const parsed = stockDisplaySettingsSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

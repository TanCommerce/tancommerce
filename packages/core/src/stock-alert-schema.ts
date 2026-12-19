import { z } from "zod";

export const STORE_STOCK_ALERT_SETTING_ID = "stock-alerts";
export const STORE_STOCK_ALERT_SETTING_KEY = "stock_alerts";

export const stockAlertSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  lowStockThreshold: z.int().positive().safe(),
  noStockEnabled: z.boolean().default(false),
  outOfStockThreshold: z.int().nonnegative().safe().default(0),
  backorderEnabled: z.boolean().default(true),
  recipients: z
    .array(z.string().trim().toLowerCase().pipe(z.email().max(254)))
    .max(10)
    .superRefine((recipients, context) => {
      const normalized = recipients.map((email) => email.trim().toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        context.addIssue({ code: "custom", message: "Recipients must be unique." });
      }
    }),
});

export type StockAlertSettings = z.infer<typeof stockAlertSettingsSchema>;

export const defaultStockAlertSettings: StockAlertSettings = {
  enabled: false,
  lowStockThreshold: 2,
  noStockEnabled: false,
  outOfStockThreshold: 0,
  backorderEnabled: true,
  recipients: [],
};

export function parseStockAlertSettingsJson(value: unknown): StockAlertSettings | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const parsed = stockAlertSettingsSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

import { z } from "zod";

export const productReviewSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  verifiedOwnersOnly: z.boolean(),
  showVerifiedOwnerLabel: z.boolean(),
});

export type ProductReviewSettings = z.infer<typeof productReviewSettingsSchema>;

export const defaultProductReviewSettings: ProductReviewSettings = {
  enabled: true,
  verifiedOwnersOnly: true,
  showVerifiedOwnerLabel: true,
};

export function parseProductReviewSettingsJson(value: unknown): ProductReviewSettings | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    const result = productReviewSettingsSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

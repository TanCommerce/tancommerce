import { z } from "zod";

export const productReviewSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  verifiedOwnersOnly: z.boolean(),
  showVerifiedOwnerLabel: z.boolean(),
  ratingsEnabled: z.boolean().optional(),
  ratingRequired: z.boolean().optional(),
});

export type ProductReviewSettings = {
  enabled: boolean;
  verifiedOwnersOnly: boolean;
  showVerifiedOwnerLabel: boolean;
  ratingsEnabled: boolean;
  ratingRequired: boolean;
};

export const defaultProductReviewSettings: ProductReviewSettings = {
  enabled: true,
  verifiedOwnersOnly: true,
  showVerifiedOwnerLabel: true,
  ratingsEnabled: true,
  ratingRequired: true,
};

export function parseProductReviewSettingsJson(value: unknown): ProductReviewSettings | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    const result = productReviewSettingsSchema.safeParse(parsed);
    return result.success
      ? {
          enabled: result.data.enabled,
          verifiedOwnersOnly: result.data.verifiedOwnersOnly,
          showVerifiedOwnerLabel: result.data.showVerifiedOwnerLabel,
          ratingsEnabled: result.data.ratingsEnabled ?? defaultProductReviewSettings.ratingsEnabled,
          ratingRequired: result.data.ratingRequired ?? defaultProductReviewSettings.ratingRequired,
        }
      : null;
  } catch {
    return null;
  }
}

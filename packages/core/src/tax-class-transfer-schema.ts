import { z } from "zod";
import { isAdditionalTaxClassSlug } from "./tax-class.ts";

export const taxClassSchema = z.strictObject({
  name: z.string().trim().min(1).max(256),
  slug: z.string().refine(isAdditionalTaxClassSlug),
  order: z.int().nonnegative().safe(),
});
export const taxClassBundleSchema = z.strictObject({
  formatVersion: z.literal(1),
  classes: z
    .array(taxClassSchema)
    .max(500)
    .refine(
      (classes) => new Set(classes.map(({ slug }) => slug)).size === classes.length,
      "Tax class slugs must be unique.",
    ),
});

import { z } from "zod";
import { PRODUCT_CSV_MAX_ROWS } from "../../core/src/product-csv.ts";

const mappingSchema = z
  .array(
    z.strictObject({
      sourceProductId: z.int().positive(),
      productId: z.string().min(1).max(200),
      excludeGlobal: z.boolean(),
    }),
  )
  .max(PRODUCT_CSV_MAX_ROWS);
export const wooAddOnMigrationOptionsSchema = z.strictObject({
  woocommerceVersion: z.literal("11.4.1"),
  currency: z.string().regex(/^[A-Z]{3}$/),
  mappings: mappingSchema,
  images: z.record(z.string(), z.string()).optional(),
  uploadPolicy: z
    .strictObject({
      maxBytes: z.int().positive(),
      mimeTypes: z.array(z.enum(["image/jpeg", "image/png", "application/pdf"])).min(1),
    })
    .optional(),
});

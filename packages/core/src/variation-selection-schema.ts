import { z } from "zod";

export const variationTermIdsSchema = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length);

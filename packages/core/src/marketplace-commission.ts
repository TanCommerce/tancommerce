import { z } from "zod";

/** Fixed vendor earnings per purchased unit, expressed in the checkout currency. */
export const vendorFixedCommissionSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount: z.int().nonnegative().safe(),
});

export type VendorFixedCommission = z.infer<typeof vendorFixedCommissionSchema>;

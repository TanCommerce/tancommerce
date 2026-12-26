import { z } from "zod";

export const pickupDetailsSchema = z.object({
  location: z.string().trim().min(1).max(500).optional(),
  instructions: z.string().trim().min(1).max(1000).optional(),
  hours: z.string().trim().min(1).max(500).optional(),
});
export type PickupDetails = z.infer<typeof pickupDetailsSchema>;

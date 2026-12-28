import { z } from "zod";

export const sellerApplicationStatus = z.enum(["pending", "approved", "declined"]);
export const sellerApplicationStatusLabel = {
  pending: "Pending",
  approved: "Approved",
  declined: "Declined",
} satisfies Record<z.infer<typeof sellerApplicationStatus>, string>;

export const sellerApplication = z.object({
  displayName: z.string(),
  description: z.string(),
  payoutCountry: z.string().optional(),
  website: z.string().optional(),
  status: sellerApplicationStatus,
  createdAt: z.iso.datetime(),
});

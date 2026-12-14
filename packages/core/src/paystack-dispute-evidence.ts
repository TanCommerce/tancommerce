import { z } from "zod";

const providerId = z
  .string()
  .regex(/^[1-9][0-9]{0,19}$/)
  .refine((id) => BigInt(id) <= 18_446_744_073_709_551_615n);
/** Authenticated correlation only; independent provider readback remains required. */
export const paystackDisputeEvidenceSchema = z.strictObject({
  disputeId: providerId,
  transactionId: providerId,
  reference: z.string().regex(/^[a-zA-Z0-9.=-]{1,100}$/),
});
export const paystackDisputeTypes = [
  "charge.dispute.create",
  "charge.dispute.remind",
  "charge.dispute.resolve",
] as const;

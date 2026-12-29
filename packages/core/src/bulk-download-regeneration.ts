import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

export const bulkDownloadRegenerationInput = z.strictObject({
  orderIds: z
    .array(z.string().regex(/^checkout-[a-f0-9]{64}$/))
    .min(1)
    .max(25)
    .refine((ids) => new Set(ids).size === ids.length, "Order IDs must be unique."),
  confirmReplace: z.literal(true),
});

/** Each order is authorized and committed independently. */
export async function runBulkDownloadRegeneration(
  input: z.input<typeof bulkDownloadRegenerationInput>,
  regenerate: (orderId: string) => Promise<{ created: number; retained: number; revoked: number }>,
) {
  const { orderIds } = bulkDownloadRegenerationInput.parse(input);
  const results: Array<
    | { orderId: string; status: "regenerated"; created: number; retained: number; revoked: number }
    | { orderId: string; status: "not_found" | "ineligible" | "unconfirmed" }
  > = [];
  for (const orderId of orderIds) {
    try {
      const { created, retained, revoked } = await regenerate(orderId);
      results.push({ orderId, status: "regenerated", created, retained, revoked });
    } catch (error) {
      const status =
        error instanceof CmsError && ["NOT_FOUND", "FORBIDDEN"].includes(error.code)
          ? "not_found"
          : error instanceof CmsError && error.code === "CONFLICT"
            ? "ineligible"
            : "unconfirmed";
      results.push({ orderId, status });
    }
  }
  return { results };
}

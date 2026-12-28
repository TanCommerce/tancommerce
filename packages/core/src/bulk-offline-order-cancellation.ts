import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

export const bulkOfflineCancellationInput = z.strictObject({
  orderIds: z
    .array(z.string().regex(/^checkout-[a-f0-9]{64}$/))
    .min(1)
    .max(25)
    .refine((ids) => new Set(ids).size === ids.length, "Order IDs must be unique."),
  confirmNoFundsReceived: z.literal(true),
});

type Outcome = "cancelled" | "not_found" | "ineligible" | "unconfirmed";

/** Each order is authorized and cancelled independently using the single-order operation. */
export async function runBulkOfflineCancellation(
  input: z.input<typeof bulkOfflineCancellationInput>,
  cancel: (orderId: string) => Promise<{ orderId: string; status: "cancelled" }>,
) {
  const { orderIds } = bulkOfflineCancellationInput.parse(input);
  const results: Array<{ orderId: string; status: Outcome }> = [];
  for (const orderId of orderIds) {
    try {
      await cancel(orderId);
      results.push({ orderId, status: "cancelled" });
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

import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

export const bulkOrderFulfillmentInput = z.strictObject({
  orderIds: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .refine((id) => id === id.trim()),
    )
    .min(1)
    .max(25)
    .refine((ids) => new Set(ids).size === ids.length, "Order IDs must be unique."),
});

type Completion = { status: "fulfilled" | "already_fulfilled" };
type Outcome = Completion["status"] | "not_found" | "ineligible" | "unconfirmed";

export async function runBulkOrderFulfillment(
  input: z.input<typeof bulkOrderFulfillmentInput>,
  complete: (orderId: string) => Promise<Completion>,
): Promise<{ results: Array<{ orderId: string; status: Outcome }> }> {
  const { orderIds } = bulkOrderFulfillmentInput.parse(input);
  const results: Array<{ orderId: string; status: Outcome }> = [];
  // Each order has its own authorization and transaction. Retrying an
  // unconfirmed result uses the existing idempotent fulfillment operation.
  for (const orderId of orderIds) {
    try {
      const { status } = await complete(orderId);
      results.push({ orderId, status });
    } catch (error) {
      const status =
        error instanceof CmsError && error.code === "NOT_FOUND"
          ? "not_found"
          : error instanceof CmsError && error.code === "CONFLICT"
            ? "ineligible"
            : "unconfirmed";
      results.push({ orderId, status });
    }
  }
  return { results };
}

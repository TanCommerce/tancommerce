import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

export const bulkOrderDetailsInput = z.strictObject({
  requests: z
    .array(
      z.strictObject({
        orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        requestId: z.uuid(),
      }),
    )
    .min(1)
    .max(25)
    .refine(
      (requests) =>
        new Set(requests.map(({ orderId }) => orderId)).size === requests.length &&
        new Set(requests.map(({ requestId }) => requestId)).size === requests.length,
      "Orders and request IDs must be distinct.",
    ),
  confirmSend: z.literal(true),
});

type Request = z.infer<typeof bulkOrderDetailsInput>["requests"][number];
type Status = "queued" | "already_queued" | "disabled" | "not_found" | "ineligible" | "unconfirmed";

/** Retry unconfirmed requests with the same IDs to avoid duplicate messages. */
export async function runBulkOrderDetails(
  input: z.input<typeof bulkOrderDetailsInput>,
  queue: (request: Request) => Promise<{ status: "queued" | "already_queued" | "disabled" }>,
) {
  const { requests } = bulkOrderDetailsInput.parse(input);
  const results: Array<{ orderId: string; requestId: string; status: Status }> = [];
  for (const request of requests) {
    try {
      const { status } = await queue(request);
      results.push({ ...request, status });
    } catch (error) {
      const status =
        error instanceof CmsError && ["NOT_FOUND", "FORBIDDEN"].includes(error.code)
          ? "not_found"
          : error instanceof CmsError && error.code === "CONFLICT"
            ? "ineligible"
            : "unconfirmed";
      results.push({ ...request, status });
    }
  }
  return { results };
}

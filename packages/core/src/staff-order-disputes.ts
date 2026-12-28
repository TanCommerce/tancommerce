import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { stripeOrderDisputeCollection } from "./collections/index.ts";

const stripeDisputeStatus = z.enum([
  "warning_needs_response",
  "warning_under_review",
  "warning_closed",
  "needs_response",
  "under_review",
  "won",
  "lost",
  "prevented",
]);

const observation = z.object({
  disputeId: z.string().regex(/^du_[a-zA-Z0-9]+$/),
  eventCreated: z.int().positive(),
  status: stripeDisputeStatus,
  reason: z
    .string()
    .max(64)
    .regex(/^[a-z_]+$/)
    .optional(),
  amount: z.int().positive().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  evidenceDueAt: z.iso.datetime().optional(),
  published: z.literal(false),
});

const statusPriority: Record<z.infer<typeof stripeDisputeStatus>, number> = {
  warning_needs_response: 0,
  warning_under_review: 1,
  warning_closed: 2,
  needs_response: 3,
  under_review: 4,
  prevented: 5,
  lost: 6,
  won: 7,
};

/** Expose only provider evidence tied to an already authorized order and Stripe checkout. */
export async function readStaffStripeDisputes(
  transaction: Pick<StorageOps, "queryDocuments">,
  context: { orderId: string; account: string; livemode: boolean; currency: string },
) {
  const { items } = await transaction.queryDocuments({
    collections: [stripeOrderDisputeCollection.name],
    where: [
      { field: "orderId", value: context.orderId, scalar: true },
      { field: "stripeAccountId", value: context.account, scalar: true },
      { field: "livemode", value: context.livemode, scalar: true },
    ],
    sort: { field: "id", dir: "asc" },
    limit: 501,
  });
  if (items.length > 500) {
    return null;
  }
  const latest = new Map<string, z.infer<typeof observation>>();
  for (const row of items) {
    const parsed = observation.safeParse(row.doc);
    if (!parsed.success || parsed.data.currency !== context.currency) {
      return null;
    }
    const next = parsed.data;
    const previous = latest.get(next.disputeId);
    if (
      !previous ||
      next.eventCreated > previous.eventCreated ||
      (next.eventCreated === previous.eventCreated &&
        statusPriority[next.status] > statusPriority[previous.status])
    ) {
      latest.set(next.disputeId, next);
    }
  }
  return [...latest.values()]
    .toSorted(
      (left, right) =>
        right.eventCreated - left.eventCreated || left.disputeId.localeCompare(right.disputeId),
    )
    .map(({ disputeId, status, amount, currency, evidenceDueAt, reason }) => ({
      disputeId,
      status,
      amount,
      currency,
      evidenceDueAt,
      reason,
    }));
}

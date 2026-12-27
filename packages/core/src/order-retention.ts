import { CmsError } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { OrderStatus, PaymentStatus } from "./types.ts";

export const ORDER_RETENTION_ID = "order-retention-policy";
const periodSchema = z
  .strictObject({
    amount: z.int().min(1).max(1000),
    unit: z.enum(["days", "weeks", "months", "years"]),
  })
  .nullable();

export const orderRetentionPolicySchema = z.strictObject({
  pending: periodSchema,
  failed: periodSchema,
  cancelled: periodSchema,
  refunded: periodSchema,
  fulfilled: periodSchema,
  removePersonalDataOnRequest: z.boolean(),
});

export type OrderRetentionPolicy = z.infer<typeof orderRetentionPolicySchema>;
export const defaultOrderRetentionPolicy: OrderRetentionPolicy = {
  pending: null,
  failed: null,
  cancelled: null,
  refunded: null,
  fulfilled: null,
  removePersonalDataOnRequest: false,
};

export function orderRetentionFromRecord(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return { policy: { ...defaultOrderRetentionPolicy }, version: "0" };
  }
  const policy = orderRetentionPolicySchema.safeParse(record.doc.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== "order_retention_policy" ||
    record.doc.published !== false ||
    !policy.success ||
    !revision.success
  ) {
    throw new CmsError("Order retention policy is invalid.", "CONFLICT");
  }
  return { policy: policy.data, version: String(revision.data) };
}

function expiration(at: number, period: NonNullable<OrderRetentionPolicy["pending"]>) {
  const date = new Date(at);
  if (period.unit === "days" || period.unit === "weeks") {
    date.setUTCDate(date.getUTCDate() + period.amount * (period.unit === "weeks" ? 7 : 1));
  } else {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + period.amount * (period.unit === "years" ? 12 : 1));
    const last = new Date(date.getTime());
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(day, last.getUTCDate()));
  }
  return date.getTime();
}

/** Produce a recommendation for a trusted host worker. This function never modifies records. */
export function planOrderRetention(input: {
  policy: OrderRetentionPolicy;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  statusChangedAt: number;
  now: number;
  onHold: boolean;
}): { action: "retain" | "trash" | "anonymize"; eligibleAt?: number } {
  const policy = orderRetentionPolicySchema.parse(input.policy);
  if (
    input.onHold !== false ||
    !Number.isSafeInteger(input.statusChangedAt) ||
    !Number.isSafeInteger(input.now) ||
    input.statusChangedAt < 0 ||
    input.now < input.statusChangedAt ||
    !Number.isFinite(new Date(input.now).getTime())
  ) {
    return { action: "retain" };
  }
  let period: OrderRetentionPolicy["pending"] = null;
  let action: "trash" | "anonymize" = "trash";
  if (input.status === "pending" && input.paymentStatus === "failed") {
    period = policy.failed;
  } else if (input.status === "pending" && input.paymentStatus === "unpaid") {
    period = policy.pending;
  } else if (input.status === "cancelled" && ["unpaid", "failed"].includes(input.paymentStatus)) {
    period = policy.cancelled;
  } else if (input.status === "refunded" && input.paymentStatus === "refunded") {
    period = policy.refunded;
    action = "anonymize";
  } else if (input.status === "fulfilled" && input.paymentStatus === "paid") {
    period = policy.fulfilled;
    action = "anonymize";
  }
  if (!period) {
    return { action: "retain" };
  }
  const eligibleAt = expiration(input.statusChangedAt, period);
  if (!Number.isFinite(eligibleAt)) {
    return { action: "retain" };
  }
  return { action: input.now >= eligibleAt ? action : "retain", eligibleAt };
}

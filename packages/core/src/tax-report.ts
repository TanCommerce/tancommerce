import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";

const taxEntrySchema = z.strictObject({
  rateId: z.union([z.string().trim().min(1).max(256), z.int().positive().safe()]),
  amount: z.int().nonnegative().safe(),
});
const taxPartSchema = z.object({ taxes: z.array(taxEntrySchema).max(100) });
const taxBreakdownSchema = z.object({
  lines: z.array(taxPartSchema).max(500),
  shipping: taxPartSchema,
  taxAmount: z.int().nonnegative().safe(),
});
const orderTaxSnapshotSchema = z.object({
  adjustments: z.object({
    tax: z.int().nonnegative().safe().optional(),
    fees: z.array(taxPartSchema).max(100).optional(),
    taxBreakdown: taxBreakdownSchema,
  }),
});
const reportableStatuses = new Set([
  "processing",
  "paid",
  "fulfilled",
  "partially_refunded",
  "refunded",
]);

export type OrderTaxReportFact = {
  orderId: string;
  placedAt: string;
  currency: string;
  status: string;
  refundedAmount: number;
  pricingSnapshot: unknown;
  refundLedger?: unknown;
  isMarketplace?: boolean;
  marketplaceRefundedAmount?: unknown;
};

type TaxRow = { date: string; currency: string; rateId: string | null; amount: bigint };
type SavedTax = { byRate: Map<string, bigint> };

function localDate(timestamp: number | string, timeZone: string) {
  const date = typeof timestamp === "number" ? new Date(timestamp) : new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Tax report date is unavailable.", "CONFLICT");
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Tax report date is unavailable.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function assertSafeAmount(value: bigint) {
  if (value < -BigInt(Number.MAX_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Order tax report totals exceed supported bounds.", "CONFLICT");
  }
}

function addAmount(target: Map<string, bigint>, key: string, amount: bigint) {
  const total = (target.get(key) ?? 0n) + amount;
  assertSafeAmount(total);
  target.set(key, total);
}

function rateTotals(entries: ReadonlyArray<z.infer<typeof taxEntrySchema>>) {
  const totals = new Map<string, bigint>();
  for (const entry of entries) {
    addAmount(totals, `rate:${String(entry.rateId)}`, BigInt(entry.amount));
  }
  return totals;
}

function readSavedTax(pricingSnapshot: unknown): SavedTax | null {
  const rawSnapshot = z.object({ adjustments: z.unknown().optional() }).safeParse(pricingSnapshot);
  if (!rawSnapshot.success || rawSnapshot.data.adjustments === undefined) {
    return null;
  }
  const rawAdjustments = z
    .object({ taxBreakdown: z.unknown().optional() })
    .safeParse(rawSnapshot.data.adjustments);
  if (!rawAdjustments.success || rawAdjustments.data.taxBreakdown === undefined) {
    return null;
  }
  const snapshot = orderTaxSnapshotSchema.safeParse(pricingSnapshot);
  if (!snapshot.success) {
    throw new CmsError("Order tax data is malformed and cannot be reported.", "CONFLICT");
  }
  const breakdown = snapshot.data.adjustments.taxBreakdown;
  if (
    snapshot.data.adjustments.tax !== undefined &&
    snapshot.data.adjustments.tax !== breakdown.taxAmount
  ) {
    throw new CmsError("Order tax allocations do not match the recorded tax total.", "CONFLICT");
  }
  const byRate = rateTotals([
    ...breakdown.lines.flatMap(({ taxes }) => taxes),
    ...breakdown.shipping.taxes,
    ...(snapshot.data.adjustments.fees?.flatMap(({ taxes }) => taxes) ?? []),
  ]);
  const attributed = [...byRate.values()].reduce((sum, amount) => sum + amount, 0n);
  const amount = BigInt(breakdown.taxAmount);
  if (attributed > amount) {
    throw new CmsError("Order tax allocations exceed the recorded tax total.", "CONFLICT");
  }
  const unattributed = amount - attributed;
  if (unattributed > 0n) {
    byRate.set("unattributed", unattributed);
  }
  return { byRate };
}

function refundTaxByRate(
  components: z.infer<typeof orderRefundLedgerSchema>["entries"][number]["components"],
) {
  if (!components) {
    return null;
  }
  const amount = [
    ...components.items.map(({ amount }) => amount),
    ...(components.shipping ? [components.shipping.amount] : []),
    ...components.fees.map(({ amount }) => amount),
  ].reduce((sum, value) => sum + BigInt(value), 0n);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Stored refund components exceed supported bounds.", "CONFLICT");
  }
  return {
    amount,
    byRate: rateTotals([
      ...components.items.flatMap(({ taxes }) => taxes),
      ...(components.shipping?.taxes ?? []),
      ...components.fees.flatMap(({ taxes }) => taxes),
    ]),
  };
}

/** Aggregate saved order tax and recorded refund tax by store-local event date and saved rate ID. */
export function buildOrderTaxReport(input: {
  orders: ReadonlyArray<OrderTaxReportFact>;
  startDate: string;
  endDate: string;
  timeZone: string;
}) {
  const byDateAndRate = new Map<string, TaxRow>();
  const totalsByCurrency = new Map<string, bigint>();
  let ordersIncluded = 0;
  let ordersMissingTaxBreakdown = 0;
  let refundsIncluded = 0;
  let refundsMissingRecordedAt = 0;
  let refundsMissingTaxAllocation = 0;
  let unconfirmedRefunds = 0;
  let marketplaceOrdersWithRefunds = 0;

  function addTax(date: string, currency: string, rateKey: string, amount: bigint) {
    const currencyTotal = (totalsByCurrency.get(currency) ?? 0n) + amount;
    assertSafeAmount(currencyTotal);
    totalsByCurrency.set(currency, currencyTotal);
    const rateId = rateKey === "unattributed" ? null : rateKey.slice("rate:".length);
    const rowKey = `${date}\u0000${currency}\u0000${rateKey}`;
    const current = byDateAndRate.get(rowKey)?.amount ?? 0n;
    const total = current + amount;
    assertSafeAmount(total);
    byDateAndRate.set(rowKey, { date, currency, rateId, amount: total });
  }

  for (const order of input.orders) {
    if (!/^[A-Z]{3}$/.test(order.currency)) {
      throw new CmsError("Order tax currency is unavailable for reporting.", "CONFLICT");
    }
    const placedDate = localDate(order.placedAt, input.timeZone);
    const includeOriginal = reportableStatuses.has(order.status);
    const inOriginalRange =
      includeOriginal && placedDate >= input.startDate && placedDate <= input.endDate;
    const emptyRefundLedger =
      order.refundLedger === undefined ||
      order.refundLedger === null ||
      z.strictObject({}).safeParse(order.refundLedger).success;
    const rawRefundLedger = emptyRefundLedger
      ? { orderId: order.orderId, entries: [] }
      : order.refundLedger;
    const parsedLedger = orderRefundLedgerSchema.safeParse(rawRefundLedger);
    if (!parsedLedger.success || parsedLedger.data.orderId !== order.orderId) {
      throw new CmsError("The stored refund ledger is inconsistent.", "CONFLICT");
    }
    const seenRequestIds = new Set<string>();
    let recordedRefundAmount = 0n;
    const allocatedRefundsByRate = new Map<string, bigint>();
    const isMarketplace = order.isMarketplace === true;
    const marketplaceRefundedAmount = z
      .int()
      .nonnegative()
      .safe()
      .safeParse(order.marketplaceRefundedAmount ?? (isMarketplace ? order.refundedAmount : 0));
    if (!marketplaceRefundedAmount.success) {
      throw new CmsError("Marketplace refund totals are unavailable for reporting.", "CONFLICT");
    }
    if (isMarketplace && marketplaceRefundedAmount.data > 0) {
      marketplaceOrdersWithRefunds += 1;
    }

    const refundsInRange: Array<{
      entry: (typeof parsedLedger.data.entries)[number];
      date: string;
      refundTax: ReturnType<typeof refundTaxByRate>;
    }> = [];
    for (const entry of parsedLedger.data.entries) {
      if (seenRequestIds.has(entry.requestId)) {
        throw new CmsError("The stored refund ledger contains a duplicate refund.", "CONFLICT");
      }
      seenRequestIds.add(entry.requestId);
      if (
        !isMarketplace &&
        (entry.status === "provider_pending" || entry.status === "provider_unknown")
      ) {
        unconfirmedRefunds += 1;
        continue;
      }
      if (entry.status !== "recorded") {
        continue;
      }
      recordedRefundAmount += BigInt(entry.amount);
      if (recordedRefundAmount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new CmsError("Stored refund totals exceed supported bounds.", "CONFLICT");
      }
      if (isMarketplace) {
        continue;
      }
      const refundedAt = entry.refundedAt ?? (entry.method === "manual" ? entry.createdAt : null);
      if (refundedAt === null) {
        refundsMissingRecordedAt += 1;
        continue;
      }
      const refundDate = localDate(refundedAt, input.timeZone);
      if (refundDate < input.startDate || refundDate > input.endDate) {
        continue;
      }
      const refundTax = refundTaxByRate(entry.components);
      if (refundTax && refundTax.amount !== BigInt(entry.amount)) {
        throw new CmsError(
          "Refund components do not match the recorded refund amount.",
          "CONFLICT",
        );
      }
      refundsInRange.push({ entry, date: refundDate, refundTax });
    }

    if (
      !Number.isSafeInteger(order.refundedAmount) ||
      order.refundedAmount < 0 ||
      (!isMarketplace && recordedRefundAmount !== BigInt(order.refundedAmount))
    ) {
      throw new CmsError("The stored refund total is inconsistent.", "CONFLICT");
    }

    const savedTax =
      inOriginalRange || refundsInRange.length > 0 ? readSavedTax(order.pricingSnapshot) : null;
    if (inOriginalRange) {
      if (!savedTax) {
        ordersMissingTaxBreakdown += 1;
      } else {
        ordersIncluded += 1;
        for (const [rateId, amount] of savedTax.byRate) {
          addTax(placedDate, order.currency, rateId, amount);
        }
      }
    }

    for (const refund of refundsInRange) {
      if (!refund.refundTax || !savedTax) {
        refundsMissingTaxAllocation += 1;
        continue;
      }
      for (const [rateId, amount] of refund.refundTax.byRate) {
        const allocatedTotal = (allocatedRefundsByRate.get(rateId) ?? 0n) + amount;
        if (allocatedTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new CmsError("Stored refund tax exceeds supported bounds.", "CONFLICT");
        }
        allocatedRefundsByRate.set(rateId, allocatedTotal);
      }
      refundsIncluded += 1;
      for (const [rateId, amount] of refund.refundTax.byRate) {
        addTax(refund.date, order.currency, rateId, -amount);
      }
    }
    if (!isMarketplace && savedTax) {
      for (const [rateId, refundedAmount] of allocatedRefundsByRate) {
        if ((savedTax.byRate.get(rateId) ?? 0n) < refundedAmount) {
          throw new CmsError("Refund tax exceeds the saved order tax allocation.", "CONFLICT");
        }
      }
    }
  }

  const complete =
    ordersMissingTaxBreakdown === 0 &&
    refundsMissingRecordedAt === 0 &&
    refundsMissingTaxAllocation === 0 &&
    unconfirmedRefunds === 0 &&
    marketplaceOrdersWithRefunds === 0;
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement_and_refund_recorded_at" as const,
    refundsIncluded: true as const,
    ordersIncluded,
    ordersMissingTaxBreakdown,
    refundsIncludedCount: refundsIncluded,
    refundsMissingRecordedAt,
    refundsMissingTaxAllocation,
    unconfirmedRefunds,
    marketplaceOrdersWithRefunds,
    complete,
    totalsByCurrency: [...totalsByCurrency.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, amount]) => ({ currency, taxAmount: Number(amount) })),
    byDateAndRate: [...byDateAndRate.values()]
      .sort(
        (left, right) =>
          left.date.localeCompare(right.date) ||
          left.currency.localeCompare(right.currency) ||
          (left.rateId ?? "").localeCompare(right.rateId ?? ""),
      )
      .map(({ amount, ...row }) => ({ ...row, taxAmount: Number(amount) })),
  };
}

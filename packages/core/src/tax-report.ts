import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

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

export type OrderTaxReportFact = {
  placedAt: string;
  currency: string;
  status: string;
  pricingSnapshot: unknown;
};

type TaxRow = { date: string; currency: string; rateId: string | null; amount: bigint };

function localDate(placedAt: string, timeZone: string) {
  const date = new Date(placedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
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
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function assertSafeAmount(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Order tax report totals exceed supported bounds.", "CONFLICT");
  }
}

/** Aggregate original order tax snapshots by store-local placement date and saved rate ID. */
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

  for (const order of input.orders) {
    if (
      !["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(order.status)
    ) {
      continue;
    }
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized order report discovery is unavailable.", "INTERNAL");
    }

    const rawSnapshot = z
      .object({ adjustments: z.unknown().optional() })
      .safeParse(order.pricingSnapshot);
    if (!rawSnapshot.success || rawSnapshot.data.adjustments === undefined) {
      ordersMissingTaxBreakdown += 1;
      continue;
    }
    const rawAdjustments = z
      .object({ taxBreakdown: z.unknown().optional() })
      .safeParse(rawSnapshot.data.adjustments);
    if (!rawAdjustments.success || rawAdjustments.data.taxBreakdown === undefined) {
      ordersMissingTaxBreakdown += 1;
      continue;
    }
    const snapshot = orderTaxSnapshotSchema.safeParse(order.pricingSnapshot);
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
    ordersIncluded += 1;
    const orderTax = BigInt(breakdown.taxAmount);
    const currencyTotal = (totalsByCurrency.get(order.currency) ?? 0n) + orderTax;
    assertSafeAmount(currencyTotal);
    totalsByCurrency.set(order.currency, currencyTotal);

    const savedEntries = [
      ...breakdown.lines.flatMap(({ taxes }) => taxes),
      ...breakdown.shipping.taxes,
      ...(snapshot.data.adjustments.fees?.flatMap(({ taxes }) => taxes) ?? []),
    ];
    const rateTotals = new Map<string, bigint>();
    for (const entry of savedEntries) {
      const rateKey = `rate:${entry.rateId}`;
      rateTotals.set(rateKey, (rateTotals.get(rateKey) ?? 0n) + BigInt(entry.amount));
    }
    const attributedTax = [...rateTotals.values()].reduce((sum, amount) => sum + amount, 0n);
    if (attributedTax > orderTax) {
      throw new CmsError("Order tax allocations exceed the recorded tax total.", "CONFLICT");
    }
    const unattributedTax = orderTax - attributedTax;
    if (unattributedTax > 0n) {
      rateTotals.set("unattributed", (rateTotals.get("unattributed") ?? 0n) + unattributedTax);
    }
    for (const [rateKey, amount] of rateTotals) {
      const rateId = rateKey === "unattributed" ? null : rateKey.slice("rate:".length);
      const key = `${date}\u0000${order.currency}\u0000${rateKey}`;
      const current = byDateAndRate.get(key)?.amount ?? 0n;
      const total = current + amount;
      assertSafeAmount(total);
      byDateAndRate.set(key, { date, currency: order.currency, rateId, amount: total });
    }
  }

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    refundsIncluded: false as const,
    ordersIncluded,
    ordersMissingTaxBreakdown,
    complete: ordersMissingTaxBreakdown === 0,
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

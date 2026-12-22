import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { storeCalendarDateRange } from "./sale-pricing.ts";

const refundFactSchema = z.strictObject({
  orderId: z.string().trim().min(1).max(256),
  requestId: z.string().trim().min(1).max(256),
  createdAt: z.int().positive().safe(),
  status: z.enum(["recorded", "provider_pending", "provider_unknown", "provider_failed"]),
  amount: z.int().positive().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export type RefundActivityFact = z.infer<typeof refundFactSchema>;

type DailyTotal = { date: string; currency: string; amount: number; refunds: number };
type RefundTotal = { amount: bigint; refunds: number };

function toTotal([currency, value]: [string, RefundTotal]) {
  return { currency, amount: Number(value.amount), refunds: value.refunds };
}

function localDate(createdAt: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(createdAt);
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Refund report date is unavailable.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function addTotal(target: { amount: bigint; refunds: number }, refund: RefundActivityFact) {
  target.amount += BigInt(refund.amount);
  target.refunds += 1;
  if (target.amount > BigInt(Number.MAX_SAFE_INTEGER) || !Number.isSafeInteger(target.refunds)) {
    throw new CmsError("Refund report totals exceed supported bounds.", "CONFLICT");
  }
}

/** Aggregate confirmed single-store refund entries without mixing currencies. */
export function createRefundActivityReportAccumulator(input: {
  startDate: string;
  endDate: string;
  timeZone: string;
}) {
  if (
    !z.iso.date().safeParse(input.startDate).success ||
    !z.iso.date().safeParse(input.endDate).success ||
    input.startDate > input.endDate ||
    !storeCalendarDateRange({
      startDate: input.startDate,
      endDate: input.endDate,
      timeZone: input.timeZone,
    })
  ) {
    throw new CmsError("The refund report date range is invalid.", "BAD_REQUEST");
  }

  const seenRefunds = new Set<string>();
  const totalsByCurrency = new Map<string, RefundTotal>();
  const byDate = new Map<string, Map<string, RefundTotal>>();
  const providerOutcomesExcludedByStatus = new Map<string, number>([
    ["provider_pending", 0],
    ["provider_unknown", 0],
    ["provider_failed", 0],
  ]);
  let recordedRefundCount = 0;

  function addRefund(value: unknown) {
    const parsed = refundFactSchema.safeParse(value);
    if (!parsed.success) {
      throw new CmsError("Refund report data is malformed.", "CONFLICT");
    }
    const refund = parsed.data;
    const identity = JSON.stringify([refund.orderId, refund.requestId]);
    if (seenRefunds.has(identity)) {
      throw new CmsError("Refund report discovery returned a duplicate refund.", "CONFLICT");
    }
    seenRefunds.add(identity);
    const date = localDate(refund.createdAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      return;
    }
    if (refund.status !== "recorded") {
      const count = (providerOutcomesExcludedByStatus.get(refund.status) ?? 0) + 1;
      if (!Number.isSafeInteger(count)) {
        throw new CmsError("Refund report totals exceed supported bounds.", "CONFLICT");
      }
      providerOutcomesExcludedByStatus.set(refund.status, count);
      return;
    }
    recordedRefundCount += 1;
    if (!Number.isSafeInteger(recordedRefundCount)) {
      throw new CmsError("Refund report totals exceed supported bounds.", "CONFLICT");
    }

    const currencyTotal = totalsByCurrency.get(refund.currency) ?? { amount: 0n, refunds: 0 };
    addTotal(currencyTotal, refund);
    totalsByCurrency.set(refund.currency, currencyTotal);

    const currenciesForDate: Map<string, RefundTotal> =
      byDate.get(date) ?? new Map<string, RefundTotal>();
    const dailyTotal = currenciesForDate.get(refund.currency) ?? { amount: 0n, refunds: 0 };
    addTotal(dailyTotal, refund);
    currenciesForDate.set(refund.currency, dailyTotal);
    byDate.set(date, currenciesForDate);
  }

  function finish() {
    return {
      startDate: input.startDate,
      endDate: input.endDate,
      timeZone: input.timeZone,
      dateBasis: "refund_entry_created_at" as const,
      recordedRefundCount,
      providerOutcomesExcludedByStatus: Object.fromEntries(providerOutcomesExcludedByStatus),
      totalsByCurrency: [...totalsByCurrency.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(toTotal),
      byDate: [...byDate.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .flatMap(([date, currencies]) =>
          [...currencies.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, value]): DailyTotal => ({ date, ...toTotal([currency, value]) })),
        ),
    };
  }

  return { addRefund, finish };
}

export function buildRefundActivityReport(input: {
  refunds: ReadonlyArray<unknown>;
  startDate: string;
  endDate: string;
  timeZone: string;
}) {
  const report = createRefundActivityReportAccumulator(input);
  for (const refund of input.refunds) {
    report.addRefund(refund);
  }
  return report.finish();
}

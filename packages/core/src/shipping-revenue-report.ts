import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";

const amountSchema = z.int().nonnegative().safe();
const taxEntrySchema = z.object({
  rateId: z.union([z.string().trim().min(1).max(256), z.int().positive().safe()]),
  amount: amountSchema,
});
const shippingTaxSchema = z.object({
  amount: amountSchema,
  netAmount: amountSchema,
  taxes: z.array(taxEntrySchema).max(100),
  taxAmount: amountSchema,
  grossAmount: amountSchema,
});
const pricingSnapshotSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  adjustments: z
    .object({
      shipping: amountSchema.optional(),
      taxBreakdown: z.object({ shipping: shippingTaxSchema.optional() }).optional(),
    })
    .optional(),
});
const emptyObjectSchema = z.strictObject({});

export type ShippingRevenueReportOrder = {
  orderId: string;
  placedAt: string;
  status: string;
  paymentStatus: string;
  currency: string;
  refundedAmount: number;
  marketplaceRefundedAmount?: unknown;
  pricingSnapshot: unknown;
  refundLedger: unknown;
};

export type ShippingRevenueReportInput = {
  orders: ReadonlyArray<ShippingRevenueReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
};

type CurrencyAccumulator = {
  shippingAmount: bigint;
  recordedShippingRefundAmount: bigint;
};

function localDate(placedAt: string, timeZone: string) {
  const date = new Date(placedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Order placement time is unavailable for shipping reporting.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
  } catch {
    throw new CmsError("The store time zone is unavailable for shipping reporting.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Order placement time is unavailable for shipping reporting.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function reportableOrder(order: ShippingRevenueReportOrder) {
  return (
    ["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(order.status) &&
    ["paid", "no_payment_required", "partially_refunded", "refunded"].includes(order.paymentStatus)
  );
}

function safeAmount(value: bigint, label: string) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError(`Shipping report ${label} exceeds supported bounds.`, "CONFLICT");
  }
  return Number(value);
}

function validateShippingTaxSnapshot(
  value: z.infer<typeof shippingTaxSchema>,
  shippingAmount: number,
) {
  const taxTotal = value.taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n);
  if (
    value.amount !== shippingAmount ||
    value.netAmount !== shippingAmount ||
    taxTotal !== BigInt(value.taxAmount) ||
    BigInt(value.amount) + BigInt(value.taxAmount) !== BigInt(value.grossAmount)
  ) {
    throw new CmsError("Shipping report tax snapshot is inconsistent.", "CONFLICT");
  }
}

function readRefundLedger(order: ShippingRevenueReportOrder) {
  if (!Number.isSafeInteger(order.refundedAmount) || order.refundedAmount < 0) {
    throw new CmsError("Shipping report refund total is invalid.", "CONFLICT");
  }
  const marketplaceRefund = order.marketplaceRefundedAmount ?? 0;
  if (
    typeof marketplaceRefund !== "number" ||
    !Number.isSafeInteger(marketplaceRefund) ||
    marketplaceRefund < 0
  ) {
    throw new CmsError("Shipping report marketplace refund total is invalid.", "CONFLICT");
  }
  if (marketplaceRefund > 0) {
    return { entries: null, marketplaceRefund: BigInt(marketplaceRefund) };
  }
  const emptyLedger =
    order.refundLedger === undefined ||
    order.refundLedger === null ||
    emptyObjectSchema.safeParse(order.refundLedger).success;
  if (emptyLedger && order.refundedAmount > 0) {
    return { entries: null, marketplaceRefund: 0n };
  }
  const ledger = orderRefundLedgerSchema.safeParse(
    emptyLedger ? { orderId: order.orderId, entries: [] } : order.refundLedger,
  );
  if (!ledger.success || ledger.data.orderId !== order.orderId) {
    throw new CmsError("Shipping report refund history is malformed.", "CONFLICT");
  }
  const recordedTotal = ledger.data.entries
    .filter((entry) => entry.status === "recorded")
    .reduce((total, entry) => total + BigInt(entry.amount), 0n);
  if (recordedTotal !== BigInt(order.refundedAmount)) {
    throw new CmsError("Shipping report refund totals do not match the order.", "CONFLICT");
  }
  if (ledger.data.entries.some((entry) => entry.currency !== order.currency)) {
    throw new CmsError("Shipping report refund currency does not match the order.", "CONFLICT");
  }
  return { entries: ledger.data.entries, marketplaceRefund: BigInt(marketplaceRefund) };
}

export function buildShippingRevenueReport(input: ShippingRevenueReportInput) {
  const totals = new Map<string, CurrencyAccumulator>();
  const seenOrderIds = new Set<string>();
  let ordersIncluded = 0;
  let ordersMissingShippingSnapshot = 0;
  let ordersMissingRefundAllocation = 0;

  for (const order of input.orders) {
    if (seenOrderIds.has(order.orderId)) {
      throw new CmsError("Shipping report discovery returned a duplicate order.", "CONFLICT");
    }
    seenOrderIds.add(order.orderId);
    if (!reportableOrder(order)) {
      continue;
    }
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError(
        "Shipping report discovery returned an order outside the date range.",
        "CONFLICT",
      );
    }
    if (!/^[A-Z]{3}$/.test(order.currency)) {
      throw new CmsError("Shipping report order currency is invalid.", "CONFLICT");
    }
    ordersIncluded += 1;
    if (!Number.isSafeInteger(ordersIncluded)) {
      throw new CmsError("Shipping report order totals exceed supported bounds.", "CONFLICT");
    }

    const currencyTotal = totals.get(order.currency) ?? {
      shippingAmount: 0n,
      recordedShippingRefundAmount: 0n,
    };
    totals.set(order.currency, currencyTotal);

    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    let shippingAmount: number | undefined;
    if (!snapshot.success || snapshot.data.adjustments?.shipping === undefined) {
      ordersMissingShippingSnapshot += 1;
    } else {
      if (snapshot.data.currency !== order.currency) {
        throw new CmsError("Shipping report currency does not match the saved order.", "CONFLICT");
      }
      shippingAmount = snapshot.data.adjustments.shipping;
      const shippingTax = snapshot.data.adjustments.taxBreakdown?.shipping;
      if (shippingTax) {
        validateShippingTaxSnapshot(shippingTax, shippingAmount);
      }
      currencyTotal.shippingAmount += BigInt(shippingAmount);
    }

    const { entries, marketplaceRefund } = readRefundLedger(order);
    let refundAllocationMissing = marketplaceRefund > 0n;
    let orderShippingRefundAmount = 0n;
    if (entries === null) {
      refundAllocationMissing = true;
    } else {
      const recordedRefunds = entries.filter((entry) => entry.status === "recorded");
      for (const entry of entries) {
        if (
          (entry.status === "provider_pending" || entry.status === "provider_unknown") &&
          (!entry.components || entry.components.shipping)
        ) {
          refundAllocationMissing = true;
        }
      }
      for (const refund of recordedRefunds) {
        if (!refund.components) {
          refundAllocationMissing = true;
          continue;
        }
        const shippingRefund = refund.components.shipping;
        if (shippingRefund && shippingAmount !== undefined) {
          const netRefund = BigInt(shippingRefund.amount) - BigInt(shippingRefund.taxAmount);
          if (netRefund < 0n) {
            throw new CmsError(
              "Shipping report refund tax exceeds the shipping refund.",
              "CONFLICT",
            );
          }
          orderShippingRefundAmount += netRefund;
          currencyTotal.recordedShippingRefundAmount += netRefund;
        }
      }
    }
    if (shippingAmount !== undefined && orderShippingRefundAmount > BigInt(shippingAmount)) {
      throw new CmsError("Shipping refunds exceed the saved order shipping charge.", "CONFLICT");
    }
    if (refundAllocationMissing) {
      ordersMissingRefundAllocation += 1;
    }
  }

  const byCurrency = [...totals.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([currency, total]) => {
      if (total.recordedShippingRefundAmount > total.shippingAmount) {
        throw new CmsError("Shipping refunds exceed the saved shipping charge.", "CONFLICT");
      }
      const netShippingAmount = total.shippingAmount - total.recordedShippingRefundAmount;
      return {
        currency,
        shippingAmount: safeAmount(total.shippingAmount, "amount"),
        recordedShippingRefundAmount: safeAmount(
          total.recordedShippingRefundAmount,
          "refund total",
        ),
        netShippingAmount: safeAmount(netShippingAmount, "net amount"),
      };
    });

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    refundsDateBasis: "original_order_placement" as const,
    ordersIncluded,
    ordersMissingShippingSnapshot,
    ordersMissingRefundAllocation,
    complete: ordersMissingShippingSnapshot === 0 && ordersMissingRefundAllocation === 0,
    byCurrency,
  };
}

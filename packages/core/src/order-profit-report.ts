import { CmsError } from "@tanstack/cms-core";
import { summarizeOrderCosts } from "./cogs.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { buildProductSalesReport } from "./product-sales-report.ts";
import type { ProductSalesReportOrder } from "./product-sales-report.ts";

type CurrencyProfit = {
  currency: string;
  orders: number;
  ordersMissingSales: number;
  ordersMissingCost: number;
  netSales: number | null;
  costOfGoods: number | null;
  grossProfit: number | null;
};

function safeAmount(value: bigint) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Order profit totals exceed supported bounds.", "CONFLICT");
  }
  return Number(value);
}

// A missing price snapshot need not erase a separately verifiable cost.
// Refund quantities must be known before any remaining cost can be reported.
function hasAllocatedRefunds(order: ProductSalesReportOrder) {
  if (
    !Number.isSafeInteger(order.refundedAmount) ||
    order.refundedAmount < 0 ||
    (order.marketplaceRefundedAmount !== undefined && order.marketplaceRefundedAmount !== 0)
  ) {
    return false;
  }
  const empty =
    order.refundLedger === null ||
    order.refundLedger === undefined ||
    (typeof order.refundLedger === "object" &&
      !Array.isArray(order.refundLedger) &&
      Object.keys(order.refundLedger).length === 0);
  const ledger = orderRefundLedgerSchema.safeParse(
    empty ? { orderId: order.orderId, entries: [] } : order.refundLedger,
  );
  if (!ledger.success || ledger.data.orderId !== order.orderId) {
    return false;
  }
  let recorded = 0n;
  for (const entry of ledger.data.entries) {
    if (entry.status === "provider_pending" || entry.status === "provider_unknown") {
      return false;
    }
    if (entry.status === "recorded") {
      if (!entry.components || entry.currency !== order.currency) {
        return false;
      }
      recorded += BigInt(entry.amount);
    }
  }
  return recorded === BigInt(order.refundedAmount);
}

/**
 * Product-only gross profit after allocated recorded refunds. No shipping,
 * fees, taxes or marketplace seller costs are inferred.
 */
export function buildOrderProfitReport(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
}) {
  if (input.startDate > input.endDate) {
    throw new CmsError("The profit report date range is invalid.", "BAD_REQUEST");
  }
  const totals = new Map<
    string,
    {
      orders: number;
      ordersMissingSales: number;
      ordersMissingCost: number;
      sales: bigint;
      cost: bigint;
    }
  >();
  for (const order of input.orders) {
    if (
      !["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(
        order.status,
      ) ||
      !["paid", "no_payment_required", "partially_refunded", "refunded"].includes(
        order.paymentStatus,
      )
    ) {
      continue;
    }
    // Reuse the product report's validated discount, tax and refund allocation.
    const sales = buildProductSalesReport({ ...input, orders: [order] });
    const total = totals.get(order.currency) ?? {
      orders: 0,
      ordersMissingSales: 0,
      ordersMissingCost: 0,
      sales: 0n,
      cost: 0n,
    };
    total.orders += 1;
    if (!sales.complete) {
      total.ordersMissingSales += 1;
    } else {
      total.sales += BigInt(sales.totalsByCurrency[0]?.netSales ?? 0);
    }
    const costs = hasAllocatedRefunds(order)
      ? summarizeOrderCosts({
          orderId: order.orderId,
          items: order.items,
          refundLedger:
            order.refundLedger &&
            typeof order.refundLedger === "object" &&
            !Array.isArray(order.refundLedger) &&
            Object.keys(order.refundLedger).length === 0
              ? undefined
              : order.refundLedger,
        })
      : null;
    if (costs === null || costs.costTotal === null) {
      total.ordersMissingCost += 1;
    } else {
      total.cost += BigInt(costs.costTotal);
    }
    totals.set(order.currency, total);
  }
  const totalsByCurrency: Array<CurrencyProfit> = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total]) => {
      const netSales = total.ordersMissingSales ? null : safeAmount(total.sales);
      const costOfGoods = total.ordersMissingCost ? null : safeAmount(total.cost);
      return {
        currency,
        orders: total.orders,
        ordersMissingSales: total.ordersMissingSales,
        ordersMissingCost: total.ordersMissingCost,
        netSales,
        costOfGoods,
        grossProfit:
          netSales === null || costOfGoods === null ? null : safeAmount(total.sales - total.cost),
      };
    });
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    refundAttribution: "original_order_placement" as const,
    complete: totalsByCurrency.every((total) => total.grossProfit !== null),
    totalsByCurrency,
  };
}

import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { storeCalendarDateRange } from "./sale-pricing.ts";

const idSchema = z.string().trim().min(1).max(256);
const amountSchema = z.int().nonnegative().safe();
const lineDiscountSchema = z.strictObject({ variantId: idSchema, amount: amountSchema });
const couponSchema = z.object({
  discount: amountSchema,
  lineDiscounts: z.array(lineDiscountSchema).max(500).optional(),
});
const taxEntrySchema = z.strictObject({
  rateId: z.union([idSchema, z.int().positive().safe()]),
  amount: amountSchema,
});
const taxLineSchema = z.object({
  variantId: idSchema,
  amount: amountSchema,
  netAmount: amountSchema,
  baseTaxAmount: amountSchema.optional(),
  taxes: z.array(taxEntrySchema).max(100),
  taxAmount: amountSchema,
  grossAmount: amountSchema,
});
const pricingSnapshotSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  adjustments: z
    .object({
      discount: amountSchema.optional(),
      tax: amountSchema.optional(),
      taxBreakdown: z
        .object({
          priceBasis: z.enum(["exclusive", "inclusive"]).optional(),
          lines: z.array(taxLineSchema).max(500),
        })
        .optional(),
    })
    .optional(),
  coupon: couponSchema.optional(),
  coupons: z.array(couponSchema).max(100).optional(),
});
const orderItemSchema = z
  .object({
    variantId: idSchema,
    quantity: z.int().positive().safe(),
    backorderedQuantity: z.int().positive().safe().optional(),
    unitAmount: amountSchema,
    lineAdjustment: z.int().safe().optional(),
  })
  .refine(
    (item) => item.backorderedQuantity === undefined || item.backorderedQuantity <= item.quantity,
  );
const emptyObjectSchema = z.strictObject({});

export type ProductSalesReportOrder = {
  orderId: string;
  placedAt: string;
  status: string;
  paymentStatus: string;
  currency: string;
  refundedAmount: number;
  marketplaceRefundedAmount?: unknown;
  items: ReadonlyArray<unknown>;
  pricingSnapshot: unknown;
  refundLedger: unknown;
};

export type ProductSalesDailyTotal = {
  date: string;
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
};

export type ProductSalesProductDailyTotal = ProductSalesDailyTotal & { productId: string };
export type ProductSalesVariantDailyTotal = ProductSalesDailyTotal & { variantId: string };

export type ProductSalesHourlyBucket = {
  hour: string;
  utcOffset: string;
  totalsByCurrency: Array<Omit<ProductSalesDailyTotal, "date">>;
};

export type ProductSalesProductHourlyBucket = {
  hour: string;
  utcOffset: string;
  totalsByProductCurrency: Array<Omit<ProductSalesProductDailyTotal, "date">>;
};

export type ProductSalesVariantHourlyBucket = {
  hour: string;
  utcOffset: string;
  totalsByVariantCurrency: Array<Omit<ProductSalesVariantDailyTotal, "date">>;
};

export type ProductSalesVariantFilter = (variantId: string, productId: string | null) => boolean;

type FilteredProductSalesCurrencyTotal = {
  itemsSold: bigint;
  netSales: bigint;
  orderIds: Set<string>;
};

type FilteredProductSalesProductTotal = FilteredProductSalesCurrencyTotal & {
  date: string;
  productId: string;
  currency: string;
};

type FilteredProductSalesVariantTotal = FilteredProductSalesCurrencyTotal & {
  date: string;
  variantId: string;
  currency: string;
};

type ProductSalesLine = {
  variantId: string;
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
};

type ProductSalesProductLine = {
  productId: string | null;
  currency: string;
  variationsSold: number;
  itemsSold: number;
  netSales: number;
  orders: number;
};

type SalesAccumulator = {
  itemsSold: bigint;
  netSales: bigint;
  orderIds: Set<string>;
};

type CategorySalesAccumulator = SalesAccumulator & {
  productIds: Set<string>;
};

type ProductSalesProductAccumulator = SalesAccumulator & {
  variantIds: Set<string>;
};

export type ProductSalesCategoryAssignment = {
  productId: string;
  /** Category IDs include the product's assigned categories and their ancestors. */
  categoryIds: ReadonlyArray<string>;
};

function localDate(placedAt: string, timeZone: string) {
  const date = new Date(placedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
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
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function reportableOrder(order: ProductSalesReportOrder) {
  return (
    ["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(order.status) &&
    ["paid", "no_payment_required", "partially_refunded", "refunded"].includes(order.paymentStatus)
  );
}

function addAmount(target: bigint, amount: number) {
  const total = target + BigInt(amount);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Product sales report totals exceed supported bounds.", "CONFLICT");
  }
  return total;
}

function snapshotForOrder(order: ProductSalesReportOrder) {
  const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
  const items = z.array(orderItemSchema).max(500).safeParse(order.items);
  if (!snapshot.success || !items.success) {
    return null;
  }
  if (snapshot.data.currency !== order.currency) {
    throw new CmsError("Product sales report currency does not match the saved order.", "CONFLICT");
  }

  const uniqueItems = new Map(items.data.map((item) => [item.variantId, item]));
  if (uniqueItems.size !== items.data.length) {
    throw new CmsError("Product sales order items are duplicated.", "CONFLICT");
  }

  const coupons = snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
  const lineDiscounts = new Map<string, bigint>();
  let couponTotal = 0n;
  let hasLineAllocations = coupons.length > 0;
  for (const coupon of coupons) {
    const couponVariants = new Set<string>();
    couponTotal += BigInt(coupon.discount);
    if (!coupon.lineDiscounts) {
      hasLineAllocations = false;
      continue;
    }
    for (const line of coupon.lineDiscounts) {
      if (!uniqueItems.has(line.variantId) || couponVariants.has(line.variantId)) {
        throw new CmsError("Product sales coupon allocation is inconsistent.", "CONFLICT");
      }
      couponVariants.add(line.variantId);
      lineDiscounts.set(
        line.variantId,
        (lineDiscounts.get(line.variantId) ?? 0n) + BigInt(line.amount),
      );
    }
  }
  const configuredDiscount = BigInt(snapshot.data.adjustments?.discount ?? 0);
  if (couponTotal !== configuredDiscount) {
    throw new CmsError("Product sales coupon total is inconsistent.", "CONFLICT");
  }
  if (
    hasLineAllocations &&
    [...lineDiscounts.values()].reduce((total, value) => total + value, 0n) !== couponTotal
  ) {
    throw new CmsError("Product sales coupon allocation is incomplete.", "CONFLICT");
  }
  if (configuredDiscount > 0n && !hasLineAllocations) {
    return null;
  }

  const taxLines = snapshot.data.adjustments?.taxBreakdown?.lines;
  if (!taxLines && (snapshot.data.adjustments?.tax ?? 0) > 0) {
    return null;
  }
  const taxAmounts = new Map<string, number>();
  const taxLineAmounts = new Map<string, number>();
  const grossAmounts = new Map<string, number>();
  if (taxLines) {
    for (const line of taxLines) {
      if (!uniqueItems.has(line.variantId) || taxAmounts.has(line.variantId)) {
        throw new CmsError("Product sales tax allocation is inconsistent.", "CONFLICT");
      }
      const taxTotal = line.taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n);
      const validInclusiveAmount =
        line.baseTaxAmount === undefined
          ? line.amount === line.grossAmount
          : line.baseTaxAmount <= line.amount &&
            BigInt(line.amount) - BigInt(line.baseTaxAmount) === BigInt(line.netAmount);
      const validAmount =
        line.amount === line.netAmount ||
        (snapshot.data.adjustments?.taxBreakdown?.priceBasis === "inclusive" &&
          validInclusiveAmount);
      if (
        !validAmount ||
        taxTotal !== BigInt(line.taxAmount) ||
        BigInt(line.netAmount) + BigInt(line.taxAmount) !== BigInt(line.grossAmount)
      ) {
        throw new CmsError("Product sales tax allocation is inconsistent.", "CONFLICT");
      }
      taxAmounts.set(line.variantId, line.netAmount);
      taxLineAmounts.set(line.variantId, line.amount);
      grossAmounts.set(line.variantId, line.grossAmount);
    }
    if (taxAmounts.size !== uniqueItems.size) {
      return null;
    }
  }

  const netByVariant = new Map<
    string,
    { quantity: number; netSales: bigint; grossSales: bigint }
  >();
  for (const item of items.data) {
    const subtotal =
      BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0);
    if (subtotal < 0n || subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CmsError("Product sales line totals exceed supported bounds.", "CONFLICT");
    }
    const expectedLineAmount = subtotal - (lineDiscounts.get(item.variantId) ?? 0n);
    if (expectedLineAmount < 0n) {
      throw new CmsError("Product sales coupon exceeds its item subtotal.", "CONFLICT");
    }
    const taxLineAmount = taxLineAmounts.get(item.variantId);
    if (taxLineAmount !== undefined && BigInt(taxLineAmount) !== expectedLineAmount) {
      throw new CmsError("Product sales tax snapshot does not match item discounts.", "CONFLICT");
    }
    netByVariant.set(item.variantId, {
      quantity: item.quantity,
      netSales: BigInt(taxAmounts.get(item.variantId) ?? Number(expectedLineAmount)),
      grossSales: BigInt(grossAmounts.get(item.variantId) ?? Number(expectedLineAmount)),
    });
  }
  return netByVariant;
}

/** Aggregate saved order product lines without mixing currencies or guessing refund allocation. */
export function buildProductSalesReport(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  categoriesByVariant?: ReadonlyMap<string, ProductSalesCategoryAssignment>;
  productByVariant?: ReadonlyMap<string, string | null>;
}) {
  if (input.startDate > input.endDate) {
    throw new CmsError(
      "The product report start date must be on or before its end date.",
      "BAD_REQUEST",
    );
  }
  const totals = new Map<string, SalesAccumulator>();
  const categoryTotals = new Map<string, CategorySalesAccumulator>();
  const productTotals = new Map<string, ProductSalesProductAccumulator>();
  let ordersIncluded = 0;
  let ordersMissingSalesSnapshot = 0;
  let ordersMissingRefundAllocation = 0;

  for (const order of input.orders) {
    if (!reportableOrder(order)) {
      continue;
    }
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    if (!/^[A-Z]{3}$/.test(order.currency)) {
      throw new CmsError("Product sales order currency is invalid.", "CONFLICT");
    }
    const source = snapshotForOrder(order);
    if (!source) {
      ordersMissingSalesSnapshot += 1;
      continue;
    }

    const marketplaceRefund = order.marketplaceRefundedAmount ?? 0;
    if (
      typeof marketplaceRefund !== "number" ||
      !Number.isSafeInteger(marketplaceRefund) ||
      marketplaceRefund < 0
    ) {
      throw new CmsError(
        "Marketplace refund totals are invalid for product reporting.",
        "CONFLICT",
      );
    }
    if (marketplaceRefund > 0) {
      ordersMissingRefundAllocation += 1;
      continue;
    }

    if (!Number.isSafeInteger(order.refundedAmount) || order.refundedAmount < 0) {
      throw new CmsError("Product sales refund total is invalid.", "CONFLICT");
    }
    const emptyLedger =
      order.refundLedger === undefined ||
      order.refundLedger === null ||
      emptyObjectSchema.safeParse(order.refundLedger).success;
    if (emptyLedger && order.refundedAmount > 0) {
      ordersMissingRefundAllocation += 1;
      continue;
    }
    const ledger = orderRefundLedgerSchema.safeParse(
      emptyLedger ? { orderId: order.orderId, entries: [] } : order.refundLedger,
    );
    if (!ledger.success || ledger.data.orderId !== order.orderId) {
      throw new CmsError("Product sales refund history is malformed.", "CONFLICT");
    }
    const recordedRefunds = ledger.data.entries.filter((entry) => entry.status === "recorded");
    const pendingRefunds = ledger.data.entries.some(
      (entry) => entry.status === "provider_pending" || entry.status === "provider_unknown",
    );
    const recordedRefundAmount = recordedRefunds.reduce(
      (total, entry) => total + BigInt(entry.amount),
      0n,
    );
    if (recordedRefundAmount !== BigInt(order.refundedAmount)) {
      throw new CmsError("Product sales refund totals do not match the order.", "CONFLICT");
    }
    if (recordedRefunds.some((entry) => entry.currency !== order.currency)) {
      throw new CmsError("Product sales refund currency does not match the order.", "CONFLICT");
    }
    if (pendingRefunds || recordedRefunds.some((entry) => !entry.components)) {
      ordersMissingRefundAllocation += 1;
      continue;
    }

    const remaining = new Map(
      [...source].map(([variantId, line]) => [
        variantId,
        { quantity: line.quantity, netSales: line.netSales, grossSales: line.grossSales },
      ]),
    );
    for (const refund of recordedRefunds) {
      for (const item of refund.components?.items ?? []) {
        const line = remaining.get(item.variantId);
        if (
          !line ||
          item.quantity > line.quantity ||
          item.taxAmount > item.amount ||
          BigInt(item.amount) > line.grossSales
        ) {
          throw new CmsError(
            "Product sales refund quantity exceeds the order snapshot.",
            "CONFLICT",
          );
        }
        const netRefund = BigInt(item.amount - item.taxAmount);
        if (netRefund > line.netSales) {
          throw new CmsError("Product sales refund exceeds the item net sales.", "CONFLICT");
        }
        remaining.set(item.variantId, {
          quantity: line.quantity - item.quantity,
          netSales: line.netSales - netRefund,
          grossSales: line.grossSales - BigInt(item.amount),
        });
      }
    }

    ordersIncluded += 1;
    for (const [variantId, line] of remaining) {
      if (line.quantity === 0 && line.netSales === 0n) {
        continue;
      }
      const key = `${variantId}\u0000${order.currency}`;
      const aggregate = totals.get(key) ?? {
        itemsSold: 0n,
        netSales: 0n,
        orderIds: new Set<string>(),
      };
      aggregate.itemsSold = addAmount(aggregate.itemsSold, line.quantity);
      aggregate.netSales = addAmount(aggregate.netSales, Number(line.netSales));
      aggregate.orderIds.add(order.orderId);
      totals.set(key, aggregate);

      if (input.productByVariant) {
        const productId = input.productByVariant.get(variantId) ?? null;
        if (productId !== null && !idSchema.safeParse(productId).success) {
          throw new CmsError("Product sales catalog assignment is inconsistent.", "CONFLICT");
        }
        const productKey = `${productId ?? ""}\u0000${order.currency}`;
        const product = productTotals.get(productKey) ?? {
          itemsSold: 0n,
          netSales: 0n,
          orderIds: new Set<string>(),
          variantIds: new Set<string>(),
        };
        product.itemsSold = addAmount(product.itemsSold, line.quantity);
        product.netSales = addAmount(product.netSales, Number(line.netSales));
        product.orderIds.add(order.orderId);
        product.variantIds.add(variantId);
        productTotals.set(productKey, product);
      }

      const assignment = input.categoriesByVariant?.get(variantId);
      if (assignment) {
        const productId = idSchema.safeParse(assignment.productId);
        if (!productId.success) {
          throw new CmsError("Product category assignment is inconsistent.", "CONFLICT");
        }
        const categoryIds = new Set<string>();
        for (const categoryId of assignment.categoryIds) {
          const parsedCategoryId = idSchema.safeParse(categoryId);
          if (!parsedCategoryId.success) {
            throw new CmsError("Product category assignment is inconsistent.", "CONFLICT");
          }
          categoryIds.add(parsedCategoryId.data);
        }
        for (const categoryId of categoryIds) {
          const categoryKey = `${categoryId}\u0000${order.currency}`;
          const category = categoryTotals.get(categoryKey) ?? {
            itemsSold: 0n,
            netSales: 0n,
            orderIds: new Set<string>(),
            productIds: new Set<string>(),
          };
          category.itemsSold = addAmount(category.itemsSold, line.quantity);
          category.netSales = addAmount(category.netSales, Number(line.netSales));
          category.orderIds.add(order.orderId);
          category.productIds.add(productId.data);
          categoryTotals.set(categoryKey, category);
        }
      }
    }
  }

  const items: Array<ProductSalesLine> = [...totals.entries()]
    .map(([key, value]) => {
      const [variantId, currency] = key.split("\u0000");
      return {
        variantId,
        currency,
        itemsSold: Number(value.itemsSold),
        netSales: Number(value.netSales),
        orders: value.orderIds.size,
      };
    })
    .sort(
      (left, right) =>
        left.variantId.localeCompare(right.variantId) ||
        left.currency.localeCompare(right.currency),
    );
  const currencyTotals = new Map<string, { itemsSold: bigint; netSales: bigint }>();
  for (const item of items) {
    const total = currencyTotals.get(item.currency) ?? {
      itemsSold: 0n,
      netSales: 0n,
    };
    total.itemsSold = addAmount(total.itemsSold, item.itemsSold);
    total.netSales = addAmount(total.netSales, item.netSales);
    currencyTotals.set(item.currency, total);
  }
  const categoryItems = [...categoryTotals.entries()]
    .map(([key, value]) => {
      const [categoryId, currency] = key.split("\u0000");
      return {
        categoryId,
        currency,
        products: value.productIds.size,
        itemsSold: Number(value.itemsSold),
        netSales: Number(value.netSales),
        orders: value.orderIds.size,
      };
    })
    .sort(
      (left, right) =>
        left.categoryId.localeCompare(right.categoryId) ||
        left.currency.localeCompare(right.currency),
    );
  const productItems: Array<ProductSalesProductLine> = [...productTotals.entries()]
    .map(([key, value]) => {
      const [productId, currency] = key.split("\u0000");
      return {
        productId: productId || null,
        currency,
        variationsSold: value.variantIds.size,
        itemsSold: Number(value.itemsSold),
        netSales: Number(value.netSales),
        orders: value.orderIds.size,
      };
    })
    .sort(
      (left, right) =>
        (left.productId ?? "").localeCompare(right.productId ?? "") ||
        left.currency.localeCompare(right.currency),
    );
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    refundAttribution: "original_order_placement" as const,
    ordersIncluded,
    ordersMissingSalesSnapshot,
    ordersMissingRefundAllocation,
    complete: ordersMissingSalesSnapshot === 0 && ordersMissingRefundAllocation === 0,
    totalsByCurrency: [...currencyTotals.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, total]) => ({
        currency,
        itemsSold: Number(total.itemsSold),
        netSales: Number(total.netSales),
        orders: [...totals.entries()]
          .filter(([key]) => key.endsWith(`\u0000${currency}`))
          .reduce((ids, [, value]) => {
            for (const orderId of value.orderIds) {
              ids.add(orderId);
            }
            return ids;
          }, new Set<string>()).size,
      })),
    items,
    ...(input.categoriesByVariant ? { categoryItems } : null),
    ...(input.productByVariant ? { productItems } : null),
  };
}

export function buildProductSalesDailyTotals(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
}): Array<ProductSalesDailyTotal> {
  if (input.startDate > input.endDate) {
    throw new CmsError(
      "The product report start date must be on or before its end date.",
      "BAD_REQUEST",
    );
  }
  const ordersByDate = new Map<string, Array<ProductSalesReportOrder>>();
  for (const order of input.orders) {
    if (!reportableOrder(order)) {
      continue;
    }
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const dailyOrders = ordersByDate.get(date) ?? [];
    dailyOrders.push(order);
    ordersByDate.set(date, dailyOrders);
  }

  const dailyTotals: Array<ProductSalesDailyTotal> = [];
  for (const [date, orders] of [...ordersByDate.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const report = buildProductSalesReport({
      orders,
      startDate: date,
      endDate: date,
      timeZone: input.timeZone,
    });
    for (const total of report.totalsByCurrency) {
      dailyTotals.push({ date, ...total });
    }
  }
  return dailyTotals;
}

function getFilteredOrderProductLines(input: {
  order: ProductSalesReportOrder;
  date: string;
  timeZone: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeVariant: ProductSalesVariantFilter;
}) {
  const report = buildProductSalesReport({
    orders: [input.order],
    startDate: input.date,
    endDate: input.date,
    timeZone: input.timeZone,
    productByVariant: input.productByVariant,
  });
  return report.items.filter((item) =>
    input.includeVariant(item.variantId, input.productByVariant.get(item.variantId) ?? null),
  );
}

function addFilteredLineTotals(
  totals: Map<string, FilteredProductSalesCurrencyTotal>,
  order: ProductSalesReportOrder,
  lines: ReturnType<typeof getFilteredOrderProductLines>,
) {
  for (const line of lines) {
    const currency = line.currency;
    const total = totals.get(currency) ?? { itemsSold: 0n, netSales: 0n, orderIds: new Set() };
    total.itemsSold = addAmount(total.itemsSold, line.itemsSold);
    total.netSales = addAmount(total.netSales, line.netSales);
    total.orderIds.add(order.orderId);
    totals.set(currency, total);
  }
}

/** Build date totals for only the variants accepted by the product report's current filters. */
export function buildFilteredProductSalesDailyTotals(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeVariant: ProductSalesVariantFilter;
}): Array<ProductSalesDailyTotal> {
  if (input.startDate > input.endDate) {
    throw new CmsError(
      "The product report start date must be on or before its end date.",
      "BAD_REQUEST",
    );
  }
  const totals = new Map<
    string,
    {
      date: string;
      currencies: Map<string, FilteredProductSalesCurrencyTotal>;
    }
  >();
  for (const order of input.orders) {
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const lines = getFilteredOrderProductLines({
      order,
      date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
      includeVariant: input.includeVariant,
    });
    if (lines.length === 0) {
      continue;
    }
    const day = totals.get(date) ?? {
      date,
      currencies: new Map<string, FilteredProductSalesCurrencyTotal>(),
    };
    addFilteredLineTotals(day.currencies, order, lines);
    totals.set(date, day);
  }
  return [...totals.values()]
    .sort((left, right) => left.date.localeCompare(right.date))
    .flatMap(({ date, currencies }) =>
      [...currencies.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([currency, total]) => ({
          date,
          currency,
          itemsSold: Number(total.itemsSold),
          netSales: Number(total.netSales),
          orders: total.orderIds.size,
        })),
    );
}

/** Build date totals per selected product without exposing order or shopper identifiers. */
export function buildFilteredProductSalesDailyTotalsByProduct(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeProduct: (productId: string) => boolean;
}): Array<ProductSalesProductDailyTotal> {
  if (input.startDate > input.endDate) {
    throw new CmsError(
      "The product report start date must be on or before its end date.",
      "BAD_REQUEST",
    );
  }
  const totals = new Map<string, FilteredProductSalesProductTotal>();
  for (const order of input.orders) {
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const report = buildProductSalesReport({
      orders: [order],
      startDate: date,
      endDate: date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
    });
    for (const line of report.productItems ?? []) {
      if (!line.productId || !input.includeProduct(line.productId)) {
        continue;
      }
      const key = `${date}\u0000${line.productId}\u0000${line.currency}`;
      const total = totals.get(key) ?? {
        date,
        productId: line.productId,
        currency: line.currency,
        itemsSold: 0n,
        netSales: 0n,
        orderIds: new Set<string>(),
      };
      total.itemsSold = addAmount(total.itemsSold, line.itemsSold);
      total.netSales = addAmount(total.netSales, line.netSales);
      total.orderIds.add(order.orderId);
      totals.set(key, total);
    }
  }
  return [...totals.values()]
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) ||
        left.productId.localeCompare(right.productId) ||
        left.currency.localeCompare(right.currency),
    )
    .map(({ date, productId, currency, itemsSold, netSales, orderIds }) => ({
      date,
      productId,
      currency,
      itemsSold: Number(itemsSold),
      netSales: Number(netSales),
      orders: orderIds.size,
    }));
}

/** Build date totals for each sold variant belonging to one selected product. */
export function buildFilteredProductSalesDailyTotalsByVariant(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  productId: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeVariant: ProductSalesVariantFilter;
}): Array<ProductSalesVariantDailyTotal> {
  if (input.startDate > input.endDate) {
    throw new CmsError(
      "The product report start date must be on or before its end date.",
      "BAD_REQUEST",
    );
  }
  const totals = new Map<string, FilteredProductSalesVariantTotal>();
  for (const order of input.orders) {
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const report = buildProductSalesReport({
      orders: [order],
      startDate: date,
      endDate: date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
    });
    for (const line of report.items) {
      if (
        input.productByVariant.get(line.variantId) !== input.productId ||
        !input.includeVariant(line.variantId, input.productId)
      ) {
        continue;
      }
      const key = `${date}\u0000${line.variantId}\u0000${line.currency}`;
      const total = totals.get(key) ?? {
        date,
        variantId: line.variantId,
        currency: line.currency,
        itemsSold: 0n,
        netSales: 0n,
        orderIds: new Set<string>(),
      };
      total.itemsSold = addAmount(total.itemsSold, line.itemsSold);
      total.netSales = addAmount(total.netSales, line.netSales);
      total.orderIds.add(order.orderId);
      totals.set(key, total);
    }
  }
  return [...totals.values()]
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) ||
        left.variantId.localeCompare(right.variantId) ||
        left.currency.localeCompare(right.currency),
    )
    .map(({ date, variantId, currency, itemsSold, netSales, orderIds }) => ({
      date,
      variantId,
      currency,
      itemsSold: Number(itemsSold),
      netSales: Number(netSales),
      orders: orderIds.size,
    }));
}

function storeLocalHourPosition(timestamp: number, formatter: Intl.DateTimeFormat) {
  const parts = formatter.formatToParts(timestamp);
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  const hour = values.get("hour");
  const minute = values.get("minute");
  const second = values.get("second");
  if (!year || !month || !day || !hour || !minute || !second) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  const date = `${year}-${month}-${day}`;
  const localMinuteAsUtc = Date.parse(`${date}T${hour}:${minute}:${second}Z`);
  if (!Number.isFinite(localMinuteAsUtc)) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  const offsetSeconds = (localMinuteAsUtc - Math.floor(timestamp / 1000) * 1000) / 1000;
  if (!Number.isInteger(offsetSeconds)) {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const sign = offsetSeconds < 0 ? "-" : "+";
  const absoluteOffset = Math.abs(offsetSeconds);
  const offsetHours = Math.floor(absoluteOffset / 3600);
  const offsetMinutes = Math.floor((absoluteOffset % 3600) / 60);
  const offsetRemainder = absoluteOffset % 60;
  const utcOffset = `${sign}${String(offsetHours).padStart(2, "0")}:${String(offsetMinutes).padStart(2, "0")}${
    offsetRemainder === 0 ? "" : `:${String(offsetRemainder).padStart(2, "0")}`
  }`;
  const hourLabel = `${hour}:00`;
  return { date, hour: hourLabel, utcOffset, key: `${date}\u0000${hourLabel}\u0000${utcOffset}` };
}

/** Build store-local hourly totals for one date, preserving repeated DST hours by UTC offset. */
export function buildProductSalesHourlyTotals(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  date: string;
  timeZone: string;
}): Array<ProductSalesHourlyBucket> {
  const dayRange = storeCalendarDateRange({
    startDate: input.date,
    endDate: input.date,
    timeZone: input.timeZone,
  });
  if (!dayRange) {
    throw new CmsError("The product report store-local date is unavailable.", "BAD_REQUEST");
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
      timeZone: input.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }

  const start = Date.parse(dayRange.startInclusive);
  const end = Date.parse(dayRange.endExclusive);
  const slots = new Map<string, ReturnType<typeof storeLocalHourPosition>>();
  // One-minute sampling preserves skipped and repeated local hours, including half-hour DST shifts.
  for (let timestamp = start; timestamp < end; timestamp += 60_000) {
    const position = storeLocalHourPosition(timestamp, formatter);
    if (position.date === input.date && !slots.has(position.key)) {
      slots.set(position.key, position);
    }
  }

  const ordersBySlot = new Map<string, Array<ProductSalesReportOrder>>();
  for (const order of input.orders) {
    if (!reportableOrder(order)) {
      continue;
    }
    const timestamp = Date.parse(order.placedAt);
    if (!Number.isFinite(timestamp)) {
      throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
    }
    const position = storeLocalHourPosition(timestamp, formatter);
    if (position.date !== input.date) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    if (!slots.has(position.key)) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const slotOrders = ordersBySlot.get(position.key) ?? [];
    slotOrders.push(order);
    ordersBySlot.set(position.key, slotOrders);
  }

  return [...slots.values()].map((slot) => {
    const orders = ordersBySlot.get(slot.key) ?? [];
    const report =
      orders.length > 0
        ? buildProductSalesReport({
            orders,
            startDate: input.date,
            endDate: input.date,
            timeZone: input.timeZone,
          })
        : null;
    return {
      hour: slot.hour,
      utcOffset: slot.utcOffset,
      totalsByCurrency:
        report?.totalsByCurrency.map(({ currency, itemsSold, netSales, orders: orderCount }) => ({
          currency,
          itemsSold,
          netSales,
          orders: orderCount,
        })) ?? [],
    };
  });
}

/** Build filtered store-local hourly totals while retaining quiet and repeated DST slots. */
export function buildFilteredProductSalesHourlyTotals(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  date: string;
  timeZone: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeVariant: ProductSalesVariantFilter;
}): Array<ProductSalesHourlyBucket> {
  const dayRange = storeCalendarDateRange({
    startDate: input.date,
    endDate: input.date,
    timeZone: input.timeZone,
  });
  if (!dayRange) {
    throw new CmsError("The product report store-local date is unavailable.", "BAD_REQUEST");
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
      timeZone: input.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const start = Date.parse(dayRange.startInclusive);
  const end = Date.parse(dayRange.endExclusive);
  const slots = new Map<string, ReturnType<typeof storeLocalHourPosition>>();
  for (let timestamp = start; timestamp < end; timestamp += 60_000) {
    const position = storeLocalHourPosition(timestamp, formatter);
    if (position.date === input.date && !slots.has(position.key)) {
      slots.set(position.key, position);
    }
  }

  const totalsBySlot = new Map<string, Map<string, FilteredProductSalesCurrencyTotal>>();
  for (const order of input.orders) {
    const position = storeLocalHourPosition(Date.parse(order.placedAt), formatter);
    if (position.date !== input.date || !slots.has(position.key)) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const lines = getFilteredOrderProductLines({
      order,
      date: input.date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
      includeVariant: input.includeVariant,
    });
    if (lines.length === 0) {
      continue;
    }
    const slot =
      totalsBySlot.get(position.key) ?? new Map<string, FilteredProductSalesCurrencyTotal>();
    addFilteredLineTotals(slot, order, lines);
    totalsBySlot.set(position.key, slot);
  }

  return [...slots.values()].map((slot) => ({
    hour: slot.hour,
    utcOffset: slot.utcOffset,
    totalsByCurrency: [...(totalsBySlot.get(slot.key)?.entries() ?? [])]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, total]) => ({
        currency,
        itemsSold: Number(total.itemsSold),
        netSales: Number(total.netSales),
        orders: total.orderIds.size,
      })),
  }));
}

/** Build store-local hourly totals for each selected product, retaining quiet and repeated DST slots. */
export function buildFilteredProductSalesHourlyTotalsByProduct(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  date: string;
  timeZone: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeProduct: (productId: string) => boolean;
}): Array<ProductSalesProductHourlyBucket> {
  const dayRange = storeCalendarDateRange({
    startDate: input.date,
    endDate: input.date,
    timeZone: input.timeZone,
  });
  if (!dayRange) {
    throw new CmsError("The product report store-local date is unavailable.", "BAD_REQUEST");
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
      timeZone: input.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const start = Date.parse(dayRange.startInclusive);
  const end = Date.parse(dayRange.endExclusive);
  const slots = new Map<string, ReturnType<typeof storeLocalHourPosition>>();
  for (let timestamp = start; timestamp < end; timestamp += 60_000) {
    const position = storeLocalHourPosition(timestamp, formatter);
    if (position.date === input.date && !slots.has(position.key)) {
      slots.set(position.key, position);
    }
  }

  const totalsBySlot = new Map<string, Map<string, FilteredProductSalesProductTotal>>();
  for (const order of input.orders) {
    const position = storeLocalHourPosition(Date.parse(order.placedAt), formatter);
    if (position.date !== input.date || !slots.has(position.key)) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const report = buildProductSalesReport({
      orders: [order],
      startDate: input.date,
      endDate: input.date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
    });
    const totals =
      totalsBySlot.get(position.key) ?? new Map<string, FilteredProductSalesProductTotal>();
    for (const line of report.productItems ?? []) {
      if (!line.productId || !input.includeProduct(line.productId)) {
        continue;
      }
      const key = `${line.productId}\u0000${line.currency}`;
      const total = totals.get(key) ?? {
        date: input.date,
        productId: line.productId,
        currency: line.currency,
        itemsSold: 0n,
        netSales: 0n,
        orderIds: new Set<string>(),
      };
      total.itemsSold = addAmount(total.itemsSold, line.itemsSold);
      total.netSales = addAmount(total.netSales, line.netSales);
      total.orderIds.add(order.orderId);
      totals.set(key, total);
    }
    if (totals.size > 0) {
      totalsBySlot.set(position.key, totals);
    }
  }

  return [...slots.values()].map((slot) => ({
    hour: slot.hour,
    utcOffset: slot.utcOffset,
    totalsByProductCurrency: [...(totalsBySlot.get(slot.key)?.values() ?? [])]
      .sort(
        (left, right) =>
          left.productId.localeCompare(right.productId) ||
          left.currency.localeCompare(right.currency),
      )
      .map(({ productId, currency, itemsSold, netSales, orderIds }) => ({
        productId,
        currency,
        itemsSold: Number(itemsSold),
        netSales: Number(netSales),
        orders: orderIds.size,
      })),
  }));
}

/** Build store-local hourly totals by sold variant for one product, retaining quiet and DST slots. */
export function buildFilteredProductSalesHourlyTotalsByVariant(input: {
  orders: ReadonlyArray<ProductSalesReportOrder>;
  date: string;
  timeZone: string;
  productId: string;
  productByVariant: ReadonlyMap<string, string | null>;
  includeVariant: ProductSalesVariantFilter;
}): Array<ProductSalesVariantHourlyBucket> {
  const dayRange = storeCalendarDateRange({
    startDate: input.date,
    endDate: input.date,
    timeZone: input.timeZone,
  });
  if (!dayRange) {
    throw new CmsError("The product report store-local date is unavailable.", "BAD_REQUEST");
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
      timeZone: input.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const start = Date.parse(dayRange.startInclusive);
  const end = Date.parse(dayRange.endExclusive);
  const slots = new Map<string, ReturnType<typeof storeLocalHourPosition>>();
  for (let timestamp = start; timestamp < end; timestamp += 60_000) {
    const position = storeLocalHourPosition(timestamp, formatter);
    if (position.date === input.date && !slots.has(position.key)) {
      slots.set(position.key, position);
    }
  }

  const totalsBySlot = new Map<string, Map<string, FilteredProductSalesVariantTotal>>();
  for (const order of input.orders) {
    const position = storeLocalHourPosition(Date.parse(order.placedAt), formatter);
    if (position.date !== input.date || !slots.has(position.key)) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    const report = buildProductSalesReport({
      orders: [order],
      startDate: input.date,
      endDate: input.date,
      timeZone: input.timeZone,
      productByVariant: input.productByVariant,
    });
    const totals =
      totalsBySlot.get(position.key) ?? new Map<string, FilteredProductSalesVariantTotal>();
    for (const line of report.items) {
      if (
        input.productByVariant.get(line.variantId) !== input.productId ||
        !input.includeVariant(line.variantId, input.productId)
      ) {
        continue;
      }
      const key = `${line.variantId}\u0000${line.currency}`;
      const total = totals.get(key) ?? {
        date: input.date,
        variantId: line.variantId,
        currency: line.currency,
        itemsSold: 0n,
        netSales: 0n,
        orderIds: new Set<string>(),
      };
      total.itemsSold = addAmount(total.itemsSold, line.itemsSold);
      total.netSales = addAmount(total.netSales, line.netSales);
      total.orderIds.add(order.orderId);
      totals.set(key, total);
    }
    if (totals.size > 0) {
      totalsBySlot.set(position.key, totals);
    }
  }

  return [...slots.values()].map((slot) => ({
    hour: slot.hour,
    utcOffset: slot.utcOffset,
    totalsByVariantCurrency: [...(totalsBySlot.get(slot.key)?.values() ?? [])]
      .sort(
        (left, right) =>
          left.variantId.localeCompare(right.variantId) ||
          left.currency.localeCompare(right.currency),
      )
      .map(({ variantId, currency, itemsSold, netSales, orderIds }) => ({
        variantId,
        currency,
        itemsSold: Number(itemsSold),
        netSales: Number(netSales),
        orders: orderIds.size,
      })),
  }));
}

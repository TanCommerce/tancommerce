import { vendorFixedCommissionSchema } from "./marketplace-commission.ts";
import type { VendorFixedCommission } from "./marketplace-commission.ts";
/** Server-derived input only. The resulting snapshot must be persisted with the accepted quote. */
export type MarketplaceAllocationInput = {
  currency: string;
  marketplaceId: string;
  defaultCommissionBps: number;
  defaultVendorFixedCommission?: VendorFixedCommission;
  policyRevision: string;
  feeBearer: "platform" | "seller" | "customer";
  routing: "payment" | "fulfillment";
  shipping: number;
  shippingAllocations?: ReadonlyArray<{ packageId: string; sellerId?: string; amount: number }>;
  tax: number;
  taxAllocations?: ReadonlyArray<{ componentId: string; sellerId?: string; amount: number }>;
  payableAmount: number;
  inclusivePriceAdjustments?: ReadonlyArray<{ lineId: string; amount: number }>;
  lines: ReadonlyArray<{
    id: string;
    sellerId?: string;
    quantity: number;
    unitAmount: number;
    commissionBps?: number;
    vendorFixedCommission?: VendorFixedCommission;
  }>;
  discounts: ReadonlyArray<{
    id: string;
    amount: number;
    eligibleLineIds: ReadonlyArray<string>;
    sellerFunded?: true;
  }>;
};

export type MarketplaceAllocationRange = {
  lineId: string;
  sellerId?: string;
  start: number;
  end: number;
  unitAmount: number;
  commissionBps: number;
  vendorFixedCommissionAmount?: number;
  commission: number;
  sellerFundedDiscount?: number;
  inclusivePriceAdjustment?: number;
  discounts: Array<{ id: string; amount: number }>;
  paid: number;
};

const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
const denominator = 10_000n;
const limit = 100_000;

function nonnegative(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validId(value: string): boolean {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value === value.trim()
  );
}

function asNumber(value: bigint): number {
  if (value < 0n || value > maxSafe) {
    throw new Error("Allocation amount exceeds safe integer bounds");
  }
  return Number(value);
}

function comparePosition(a: MarketplaceAllocationRange, b: MarketplaceAllocationRange): number {
  return (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0) || a.start - b.start;
}

export function marketplaceSellerUnitShare(range: MarketplaceAllocationRange) {
  return range.sellerId ? marketplaceCommissionBasis(range) - range.commission : 0;
}

function marketplaceCommissionBasis(range: MarketplaceAllocationRange) {
  return asNumber(
    BigInt(range.unitAmount) -
      BigInt(range.sellerFundedDiscount ?? 0) +
      BigInt(range.inclusivePriceAdjustment ?? 0),
  );
}

type MarketplaceTaxBreakdown = {
  priceBasis?: "inclusive" | "exclusive";
  shipping: { taxAmount: number };
  lines: ReadonlyArray<{ variantId: string; amount: number; grossAmount: number }>;
};

export function marketplaceQuoteTax(adjustments: {
  tax: number;
  taxBreakdown?: MarketplaceTaxBreakdown;
}) {
  const breakdown = adjustments.taxBreakdown;
  if (breakdown?.priceBasis !== "inclusive") {
    return { tax: adjustments.tax, inclusivePriceAdjustments: [] };
  }
  return {
    tax: breakdown.shipping.taxAmount,
    inclusivePriceAdjustments: breakdown.lines.flatMap((line) =>
      line.grossAmount === line.amount
        ? []
        : [{ lineId: line.variantId, amount: line.grossAmount - line.amount }],
    ),
  };
}

export function matchesMarketplaceQuoteTax(
  allocation: Pick<MarketplaceAllocationInput, "tax" | "inclusivePriceAdjustments">,
  adjustments: Parameters<typeof marketplaceQuoteTax>[0],
) {
  const expected = marketplaceQuoteTax(adjustments);
  const saved = allocation.inclusivePriceAdjustments ?? [];
  const byLine = new Map(saved.map(({ lineId, amount }) => [lineId, amount]));
  return (
    allocation.tax === expected.tax &&
    saved.length === expected.inclusivePriceAdjustments.length &&
    expected.inclusivePriceAdjustments.every(({ lineId, amount }) => byLine.get(lineId) === amount)
  );
}

/** Calculate lossless unit-index ranges without expanding large quantities. */
export function createMarketplaceAllocation(input: MarketplaceAllocationInput) {
  if (
    !/^[A-Z]{3}$/.test(input.currency) ||
    !validId(input.marketplaceId) ||
    !validId(input.policyRevision) ||
    !nonnegative(input.defaultCommissionBps) ||
    input.defaultCommissionBps > 10_000 ||
    (input.defaultVendorFixedCommission !== undefined &&
      (!vendorFixedCommissionSchema.safeParse(input.defaultVendorFixedCommission).success ||
        input.defaultVendorFixedCommission.currency !== input.currency)) ||
    !nonnegative(input.shipping) ||
    !nonnegative(input.tax) ||
    !nonnegative(input.payableAmount) ||
    !["platform", "seller", "customer"].includes(input.feeBearer) ||
    !["payment", "fulfillment"].includes(input.routing) ||
    input.lines.length === 0 ||
    input.lines.length > limit ||
    input.discounts.length > 1000
  ) {
    throw new Error("Invalid marketplace allocation input");
  }
  const lines = new Map<string, string | undefined>();
  const sellerRates = new Map<string, number>();
  const sellerGroups = new Map<string, Array<MarketplaceAllocationRange>>();
  const ranges: Array<MarketplaceAllocationRange> = [];
  let subtotal = 0n;
  for (const line of input.lines) {
    if (
      !validId(line.id) ||
      lines.has(line.id) ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      !nonnegative(line.unitAmount) ||
      (line.sellerId !== undefined && !validId(line.sellerId)) ||
      (line.sellerId === undefined &&
        (line.commissionBps !== undefined || line.vendorFixedCommission !== undefined)) ||
      (line.vendorFixedCommission !== undefined &&
        (!vendorFixedCommissionSchema.safeParse(line.vendorFixedCommission).success ||
          line.vendorFixedCommission.currency !== input.currency ||
          line.commissionBps !== undefined))
    ) {
      throw new Error("Invalid marketplace allocation line");
    }
    lines.set(line.id, line.sellerId);
    const fixed = line.sellerId
      ? (line.vendorFixedCommission ??
        (line.commissionBps === undefined ? input.defaultVendorFixedCommission : undefined))
      : undefined;
    const rate =
      line.sellerId === undefined || fixed ? 0 : (line.commissionBps ?? input.defaultCommissionBps);
    if (!nonnegative(rate) || rate > 10_000) {
      throw new Error("Invalid seller commission");
    }
    if (line.sellerId) {
      sellerRates.set(line.sellerId, rate);
    }
    subtotal += BigInt(line.unitAmount) * BigInt(line.quantity);
    asNumber(subtotal);
    const range: MarketplaceAllocationRange = {
      lineId: line.id,
      start: 0,
      end: line.quantity,
      unitAmount: line.unitAmount,
      commissionBps: rate,
      ...(fixed ? { vendorFixedCommissionAmount: fixed.amount } : null),
      commission: 0,
      discounts: [],
      paid: line.unitAmount,
    };
    if (line.sellerId) {
      range.sellerId = line.sellerId;
      const groups = sellerGroups.get(line.sellerId) ?? [];
      groups.push(range);
      sellerGroups.set(line.sellerId, groups);
    }
    ranges.push(range);
  }
  function incrementFirst(
    range: MarketplaceAllocationRange,
    quantity: number,
    apply: (value: MarketplaceAllocationRange) => void,
  ) {
    if (quantity === 0) {
      return;
    }
    if (quantity < range.end - range.start) {
      const index = ranges.indexOf(range);
      const tail = {
        ...range,
        start: range.start + quantity,
        discounts: range.discounts.map((entry) => ({ ...entry })),
      };
      range.end = tail.start;
      ranges.splice(index + 1, 0, tail);
      if (ranges.length > limit) {
        throw new Error("Marketplace allocation is too complex");
      }
    }
    apply(range);
  }
  function allocateCommissions(
    groupsBySeller: ReadonlyMap<string, Array<MarketplaceAllocationRange>>,
  ) {
    for (const groups of groupsBySeller.values()) {
      let exact = 0n;
      let floorTotal = 0n;
      const ranked = groups.flatMap((range) => {
        const basis = marketplaceCommissionBasis(range);
        if (range.vendorFixedCommissionAmount !== undefined) {
          range.commission = Math.max(0, basis - range.vendorFixedCommissionAmount);
          return [];
        }
        const value = BigInt(basis) * BigInt(range.commissionBps);
        range.commission = Number(value / denominator);
        const quantity = BigInt(range.end - range.start);
        exact += value * quantity;
        floorTotal += BigInt(range.commission) * quantity;
        return [{ range, remainder: value % denominator }];
      });
      let remaining = (exact + denominator / 2n) / denominator - floorTotal;
      ranked.sort((a, b) =>
        a.remainder === b.remainder
          ? comparePosition(a.range, b.range)
          : a.remainder > b.remainder
            ? -1
            : 1,
      );
      for (const { range } of ranked) {
        const count = Number(
          remaining < BigInt(range.end - range.start) ? remaining : BigInt(range.end - range.start),
        );
        incrementFirst(range, count, (value) => {
          value.commission += 1;
        });
        remaining -= BigInt(count);
      }
    }
  }
  const hasSellerFundedDiscounts = input.discounts.some((discount) => discount.sellerFunded);
  if (!hasSellerFundedDiscounts && !input.inclusivePriceAdjustments) {
    allocateCommissions(sellerGroups);
  }
  const discountIds = new Set<string>();
  let discountTotal = 0n;
  let discountWork = 0;
  for (const discount of input.discounts) {
    discountWork += ranges.length;
    if (discountWork > 2_000_000) {
      throw new Error("Marketplace allocation is too complex");
    }
    if (
      !validId(discount.id) ||
      discountIds.has(discount.id) ||
      !nonnegative(discount.amount) ||
      discount.eligibleLineIds.length === 0 ||
      new Set(discount.eligibleLineIds).size !== discount.eligibleLineIds.length ||
      discount.eligibleLineIds.some((id) => !lines.has(id))
    ) {
      throw new Error("Invalid marketplace discount");
    }
    if (discount.sellerFunded) {
      const owners = new Set(discount.eligibleLineIds.map((id) => lines.get(id)));
      if (owners.size !== 1 || owners.has(undefined)) {
        throw new Error("Seller-funded discounts must belong to one seller");
      }
    }
    discountIds.add(discount.id);
    discountTotal += BigInt(discount.amount);
    asNumber(discountTotal);
    const eligible = new Set(discount.eligibleLineIds);
    const groups = ranges.filter((range) => eligible.has(range.lineId) && range.paid > 0);
    const total = groups.reduce(
      (sum, range) => sum + BigInt(range.paid) * BigInt(range.end - range.start),
      0n,
    );
    if (BigInt(discount.amount) > total) {
      throw new Error("Discount exceeds eligible merchandise");
    }
    if (discount.amount === 0) {
      continue;
    }
    let floorTotal = 0n;
    const ranked = groups.map((range) => {
      const numerator = BigInt(discount.amount) * BigInt(range.paid);
      const share = Number(numerator / total);
      const remainder = numerator % total;
      range.paid -= share;
      if (share) {
        if (discount.sellerFunded) {
          range.sellerFundedDiscount = (range.sellerFundedDiscount ?? 0) + share;
        }
        range.discounts.push({ id: discount.id, amount: share });
      }
      floorTotal += BigInt(share) * BigInt(range.end - range.start);
      return { range, remainder };
    });
    let remaining = BigInt(discount.amount) - floorTotal;
    ranked.sort((a, b) =>
      a.remainder === b.remainder
        ? comparePosition(a.range, b.range)
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
    for (const { range } of ranked) {
      const count = Number(
        remaining < BigInt(range.end - range.start) ? remaining : BigInt(range.end - range.start),
      );
      incrementFirst(range, count, (value) => {
        value.paid -= 1;
        if (discount.sellerFunded) {
          value.sellerFundedDiscount = (value.sellerFundedDiscount ?? 0) + 1;
        }
        const entry = value.discounts.find((item) => item.id === discount.id);
        if (entry) {
          entry.amount += 1;
        } else {
          value.discounts.push({ id: discount.id, amount: 1 });
        }
      });
      remaining -= BigInt(count);
    }
  }
  let priceAdjustmentTotal = 0n;
  if (input.inclusivePriceAdjustments) {
    const byLine = new Map<string, Array<MarketplaceAllocationRange>>();
    for (const range of ranges) {
      const group = byLine.get(range.lineId) ?? [];
      group.push(range);
      byLine.set(range.lineId, group);
    }
    const seen = new Set<string>();
    for (const { lineId, amount } of input.inclusivePriceAdjustments) {
      const group = byLine.get(lineId);
      if (!group || seen.has(lineId) || !Number.isSafeInteger(amount) || amount === 0) {
        throw new Error("Invalid inclusive marketplace price adjustment");
      }
      seen.add(lineId);
      priceAdjustmentTotal += BigInt(amount);
      const removing = amount < 0;
      const magnitude = BigInt(Math.abs(amount));
      const weightTotal = group.reduce(
        (sum, range) => sum + BigInt(removing ? range.paid : 1) * BigInt(range.end - range.start),
        0n,
      );
      if (removing && magnitude > weightTotal) {
        throw new Error("Inclusive adjustment exceeds paid merchandise");
      }
      let distributed = 0n;
      const ranked = group.map((range) => {
        const numerator = magnitude * BigInt(removing ? range.paid : 1);
        const share = numerator / weightTotal;
        const delta = Number(share) * (removing ? -1 : 1);
        range.paid = asNumber(BigInt(range.paid) + BigInt(delta));
        if (delta) {
          range.inclusivePriceAdjustment = delta;
        }
        distributed += share * BigInt(range.end - range.start);
        return { range, remainder: numerator % weightTotal };
      });
      ranked.sort((a, b) =>
        a.remainder === b.remainder
          ? comparePosition(a.range, b.range)
          : a.remainder > b.remainder
            ? -1
            : 1,
      );
      for (const { range } of ranked) {
        const remaining = magnitude - distributed;
        const quantity = BigInt(range.end - range.start);
        const count = remaining < quantity ? remaining : quantity;
        incrementFirst(range, Number(count), (value) => {
          const delta = removing ? -1 : 1;
          value.paid = asNumber(BigInt(value.paid) + BigInt(delta));
          value.inclusivePriceAdjustment = (value.inclusivePriceAdjustment ?? 0) + delta;
        });
        distributed += count;
      }
    }
  }
  if (hasSellerFundedDiscounts || input.inclusivePriceAdjustments) {
    const updatedGroups = new Map<string, Array<MarketplaceAllocationRange>>();
    for (const range of ranges) {
      if (range.sellerId) {
        const groups = updatedGroups.get(range.sellerId) ?? [];
        groups.push(range);
        updatedGroups.set(range.sellerId, groups);
      }
    }
    allocateCommissions(updatedGroups);
  }
  const total =
    subtotal - discountTotal + priceAdjustmentTotal + BigInt(input.shipping) + BigInt(input.tax);
  if (asNumber(total) !== input.payableAmount) {
    throw new Error("Allocation does not match payable amount");
  }
  const sellerAmounts = new Map<string, bigint>();
  for (const range of ranges) {
    if (range.sellerId) {
      sellerAmounts.set(
        range.sellerId,
        (sellerAmounts.get(range.sellerId) ?? 0n) +
          BigInt(marketplaceSellerUnitShare(range)) * BigInt(range.end - range.start),
      );
    }
  }
  if (input.shippingAllocations) {
    const ids = new Set<string>();
    let allocatedShipping = 0n;
    if (input.shippingAllocations.length === 0 || input.shippingAllocations.length > 20) {
      throw new Error("Invalid marketplace shipping packages");
    }
    for (const entry of input.shippingAllocations) {
      if (
        !/^[a-zA-Z0-9_-]{1,100}$/.test(entry.packageId) ||
        ids.has(entry.packageId) ||
        !nonnegative(entry.amount) ||
        (entry.sellerId !== undefined && !sellerRates.has(entry.sellerId))
      ) {
        throw new Error("Invalid marketplace shipping allocation");
      }
      ids.add(entry.packageId);
      allocatedShipping += BigInt(entry.amount);
      if (entry.sellerId) {
        sellerAmounts.set(
          entry.sellerId,
          (sellerAmounts.get(entry.sellerId) ?? 0n) + BigInt(entry.amount),
        );
      }
    }
    if (allocatedShipping !== BigInt(input.shipping)) {
      throw new Error("Marketplace shipping does not match the payment");
    }
  }
  if (input.taxAllocations) {
    const ids = new Set<string>();
    let allocatedTax = 0n;
    const packageOwners = new Map(
      input.shippingAllocations?.map(({ packageId, sellerId }) => [packageId, sellerId]),
    );
    if (!input.taxAllocations.length || input.taxAllocations.length > limit) {
      throw new Error("Invalid marketplace tax components");
    }
    for (const entry of input.taxAllocations) {
      if (
        entry.componentId.length > 300 ||
        !/^(?:item|shipping):[^\n\r]+$/.test(entry.componentId) ||
        entry.componentId !== entry.componentId.trim() ||
        ids.has(entry.componentId) ||
        !nonnegative(entry.amount) ||
        (entry.sellerId !== undefined && !sellerRates.has(entry.sellerId)) ||
        (entry.componentId.startsWith("item:") &&
          (!lines.has(entry.componentId.slice(5)) ||
            lines.get(entry.componentId.slice(5)) !== entry.sellerId)) ||
        (entry.componentId.startsWith("shipping:") &&
          (!packageOwners.has(entry.componentId.slice(9)) ||
            packageOwners.get(entry.componentId.slice(9)) !== entry.sellerId))
      ) {
        throw new Error("Invalid marketplace tax allocation");
      }
      ids.add(entry.componentId);
      allocatedTax += BigInt(entry.amount);
      if (entry.sellerId) {
        sellerAmounts.set(
          entry.sellerId,
          (sellerAmounts.get(entry.sellerId) ?? 0n) + BigInt(entry.amount),
        );
      }
    }
    if (allocatedTax !== BigInt(input.tax)) {
      throw new Error("Marketplace tax does not match the payment");
    }
  }
  const sellers = [...sellerRates.keys()]
    .sort()
    .map((sellerId) => ({ sellerId, amount: asNumber(sellerAmounts.get(sellerId) ?? 0n) }));
  const sellerTotal = sellers.reduce((sum, seller) => sum + BigInt(seller.amount), 0n);
  const platformAmount = asNumber(total - sellerTotal);
  return {
    currency: input.currency,
    marketplaceId: input.marketplaceId,
    policyRevision: input.policyRevision,
    feeBearer: input.feeBearer,
    routing: input.routing,
    shipping: input.shipping,
    ...(input.shippingAllocations
      ? { shippingAllocations: input.shippingAllocations.map((entry) => ({ ...entry })) }
      : null),
    tax: input.tax,
    ...(input.taxAllocations
      ? { taxAllocations: input.taxAllocations.map((entry) => ({ ...entry })) }
      : null),
    discounts: input.discounts.map((discount) => ({
      ...discount,
      eligibleLineIds: [...discount.eligibleLineIds],
    })),
    ...(input.inclusivePriceAdjustments
      ? {
          inclusivePriceAdjustments: input.inclusivePriceAdjustments.map((entry) => ({ ...entry })),
        }
      : null),
    payableAmount: input.payableAmount,
    platformAmount,
    sellers,
    ranges: ranges.sort(comparePosition),
  };
}

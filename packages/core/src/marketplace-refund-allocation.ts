import { z } from "zod";
import {
  createMarketplaceAllocation,
  marketplaceSellerUnitShare,
} from "./marketplace-allocation.ts";
import type { MarketplaceAllocationInput } from "./marketplace-allocation.ts";

const id = z.string().min(1).max(256);
const amount = z.int().nonnegative();
const unitRange = z.strictObject({
  lineId: id,
  sellerId: id.optional(),
  start: amount,
  end: amount,
  unitAmount: amount,
  commissionBps: amount.max(10_000),
  vendorFixedCommissionAmount: amount.optional(),
  commission: amount,
  sellerFundedDiscount: amount.optional(),
  inclusivePriceAdjustment: z.int().optional(),
  paid: amount,
  discounts: z.array(z.strictObject({ id, amount })),
});
const shippingPackageSelection = z.strictObject({ packageId: id, amount: z.int().positive() });
const shippingPackageSelections = z.array(shippingPackageSelection).max(20);
const taxRefundSelections = z
  .array(
    z.strictObject({
      componentId: z.string().min(1).max(300),
      amount: z.int().positive(),
    }),
  )
  .max(100_000);
const snapshotSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  marketplaceId: id.refine((value) => value === value.trim()),
  policyRevision: id,
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
  shipping: amount,
  shippingAllocations: z
    .array(z.strictObject({ packageId: id, sellerId: id.optional(), amount }))
    .max(20)
    .optional(),
  tax: amount,
  taxAllocations: z
    .array(
      z.strictObject({ componentId: z.string().min(1).max(300), sellerId: id.optional(), amount }),
    )
    .max(100_000)
    .optional(),
  inclusivePriceAdjustments: z
    .array(z.strictObject({ lineId: id, amount: z.int() }))
    .max(100_000)
    .optional(),
  payableAmount: amount,
  platformAmount: amount,
  sellers: z.array(z.strictObject({ sellerId: id, amount })),
  discounts: z.array(
    z.strictObject({
      id,
      amount,
      eligibleLineIds: z.array(id),
      sellerFunded: z.literal(true).optional(),
    }),
  ),
  ranges: z.array(unitRange).min(1).max(100_000),
});
const occupiedSchema = z.strictObject({
  units: z.array(z.strictObject({ lineId: id, start: amount, end: amount })).max(100_000),
  shipping: amount,
  shippingPackages: shippingPackageSelections.optional(),
  tax: amount,
  taxComponents: taxRefundSelections.optional(),
});
export const marketplaceRefundSelectionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("full") }),
  z.strictObject({
    kind: z.literal("partial"),
    lines: z.array(z.strictObject({ lineId: id, quantity: z.int().positive() })).max(100_000),
    shipping: amount,
    shippingPackages: shippingPackageSelections.optional(),
    tax: amount,
    taxComponents: taxRefundSelections.optional(),
  }),
]);

type Snapshot = ReturnType<typeof createMarketplaceAllocation>;
type Range = Snapshot["ranges"][number];
type AllocationLine = MarketplaceAllocationInput["lines"][number];
type Occupied = z.input<typeof occupiedSchema>;
type Selection = z.input<typeof marketplaceRefundSelectionSchema>;

function normalize(snapshot: Snapshot) {
  return [
    snapshot.currency,
    snapshot.marketplaceId,
    snapshot.policyRevision,
    snapshot.feeBearer,
    snapshot.routing,
    snapshot.shipping,
    snapshot.shippingAllocations?.map((entry) => [
      entry.packageId,
      entry.sellerId ?? null,
      entry.amount,
    ]) ?? null,
    snapshot.tax,
    snapshot.taxAllocations?.map((entry) => [
      entry.componentId,
      entry.sellerId ?? null,
      entry.amount,
    ]) ?? null,
    snapshot.inclusivePriceAdjustments?.map(({ lineId, amount }) => [lineId, amount]) ?? null,
    snapshot.payableAmount,
    snapshot.platformAmount,
    snapshot.sellers.map((seller) => [seller.sellerId, seller.amount]),
    snapshot.discounts.map((discount) => [
      discount.id,
      discount.amount,
      discount.eligibleLineIds,
      discount.sellerFunded ?? null,
    ]),
    snapshot.ranges.map((range) => [
      range.lineId,
      range.sellerId ?? null,
      range.start,
      range.end,
      range.unitAmount,
      range.commissionBps,
      range.vendorFixedCommissionAmount ?? null,
      range.commission,
      range.sellerFundedDiscount ?? null,
      range.paid,
      range.inclusivePriceAdjustment ?? null,
      range.discounts.map((discount) => [discount.id, discount.amount]),
    ]),
  ];
}

/** Check internal consistency; trusted storage must protect the original snapshot. */
export function validateMarketplaceAllocationSnapshot(value: unknown): Snapshot {
  const stored = snapshotSchema.parse(value);
  const lines = new Map<string, AllocationLine>();
  for (const range of stored.ranges) {
    const line = lines.get(range.lineId);
    if (
      range.end <= range.start ||
      (line &&
        (line.quantity !== range.start ||
          line.unitAmount !== range.unitAmount ||
          line.sellerId !== range.sellerId ||
          (line.commissionBps ?? 0) !== range.commissionBps ||
          line.vendorFixedCommission?.amount !== range.vendorFixedCommissionAmount)) ||
      (!line && range.start !== 0)
    ) {
      throw new Error("Invalid marketplace allocation ranges");
    }
    if (line) {
      line.quantity = range.end;
    } else {
      const entry: AllocationLine = {
        id: range.lineId,
        quantity: range.end,
        unitAmount: range.unitAmount,
      };
      if (range.sellerId !== undefined) {
        entry.sellerId = range.sellerId;
        if (range.vendorFixedCommissionAmount !== undefined) {
          if (range.commissionBps !== 0) {
            throw new Error("Invalid fixed vendor commission.");
          }
          entry.vendorFixedCommission = {
            currency: stored.currency,
            amount: range.vendorFixedCommissionAmount,
          };
        } else {
          entry.commissionBps = range.commissionBps;
        }
      } else if (range.commissionBps !== 0 || range.vendorFixedCommissionAmount !== undefined) {
        throw new Error("Invalid platform allocation");
      }
      lines.set(range.lineId, entry);
    }
  }
  const recomputed = createMarketplaceAllocation({
    currency: stored.currency,
    marketplaceId: stored.marketplaceId,
    policyRevision: stored.policyRevision,
    defaultCommissionBps: 0,
    feeBearer: stored.feeBearer,
    routing: stored.routing,
    shipping: stored.shipping,
    ...(stored.shippingAllocations ? { shippingAllocations: stored.shippingAllocations } : null),
    tax: stored.tax,
    ...(stored.inclusivePriceAdjustments
      ? { inclusivePriceAdjustments: stored.inclusivePriceAdjustments }
      : null),
    ...(stored.taxAllocations ? { taxAllocations: stored.taxAllocations } : null),
    payableAmount: stored.payableAmount,
    discounts: stored.discounts,
    lines: [...lines.values()],
  });
  if (JSON.stringify(normalize(stored)) !== JSON.stringify(normalize(recomputed))) {
    throw new Error("Marketplace allocation is inconsistent");
  }
  return recomputed;
}

function safe(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Refund allocation exceeds safe integer bounds");
  }
  return Number(value);
}

function resolveRefundComponents(input: {
  balances?: ReadonlyArray<{ id: string; amount: number }>;
  reserved?: ReadonlyArray<{ id: string; amount: number }>;
  requested?: ReadonlyArray<{ id: string; amount: number }>;
  reservedTotal: number;
  refundTotal: number;
  full: boolean;
  component: "shipping" | "tax";
}) {
  if (!input.balances) {
    if (input.requested || input.reserved) {
      throw new Error(`The order has no itemized ${input.component} allocation`);
    }
    return undefined;
  }
  const available = new Map(input.balances.map(({ id, amount }) => [id, amount]));
  const reserved = new Map(input.reserved?.map(({ id, amount }) => [id, amount]));
  if (
    reserved.size !== (input.reserved?.length ?? 0) ||
    [...reserved.values()].reduce((sum, amount) => sum + BigInt(amount), 0n) !==
      BigInt(input.reservedTotal)
  ) {
    throw new Error(`Reserved ${input.component} components are inconsistent`);
  }
  for (const [id, amount] of reserved) {
    const balance = available.get(id);
    if (balance === undefined || amount > balance) {
      throw new Error(`Reserved ${input.component} exceeds the component allocation`);
    }
    available.set(id, balance - amount);
  }
  const selected = input.full
    ? [...available].flatMap(([id, amount]) => (amount > 0 ? [{ id, amount }] : []))
    : (input.requested ?? []);
  if (
    new Set(selected.map(({ id }) => id)).size !== selected.length ||
    selected.reduce((sum, entry) => sum + BigInt(entry.amount), 0n) !== BigInt(input.refundTotal) ||
    selected.some(({ id, amount }) => amount > (available.get(id) ?? 0))
  ) {
    throw new Error(`Select refundable components for the requested ${input.component} amount`);
  }
  return selected;
}

/** Caller must obtain reservations under the same atomic balance lock before using this result. */
export function calculateMarketplaceRefund(
  snapshotValue: unknown,
  occupiedValue: Occupied,
  selectionValue: Selection,
) {
  const snapshot = validateMarketplaceAllocationSnapshot(snapshotValue);
  const occupied = occupiedSchema.parse(occupiedValue);
  const selection = marketplaceRefundSelectionSchema.parse(selectionValue);
  if (occupied.shipping > snapshot.shipping || occupied.tax > snapshot.tax) {
    throw new Error("Refunded components exceed the allocation");
  }
  const lines = new Map<string, Array<Range>>();
  for (const range of snapshot.ranges) {
    const entries = lines.get(range.lineId) ?? [];
    entries.push(range);
    lines.set(range.lineId, entries);
  }
  const blocked = new Map<string, Array<{ start: number; end: number }>>();
  for (const unit of occupied.units) {
    const ranges = lines.get(unit.lineId);
    const final = ranges?.at(-1);
    if (!final || unit.end <= unit.start || unit.end > final.end) {
      throw new Error("Invalid reserved refund units");
    }
    const entries = blocked.get(unit.lineId) ?? [];
    entries.push({ start: unit.start, end: unit.end });
    blocked.set(unit.lineId, entries);
  }
  for (const entries of blocked.values()) {
    entries.sort((a, b) => a.start - b.start);
    for (let index = 1; index < entries.length; index++) {
      if (entries[index].start < entries[index - 1].end) {
        throw new Error("Overlapping reserved refund units");
      }
    }
  }
  const requested = new Map<string, number>();
  if (selection.kind === "partial") {
    for (const line of selection.lines) {
      if (!lines.has(line.lineId) || requested.has(line.lineId)) {
        throw new Error("Invalid refund line selection");
      }
      requested.set(line.lineId, line.quantity);
    }
    if (!requested.size && !selection.shipping && !selection.tax) {
      throw new Error("Refund must select units or components");
    }
  }
  const shipping =
    selection.kind === "full" ? snapshot.shipping - occupied.shipping : selection.shipping;
  const tax = selection.kind === "full" ? snapshot.tax - occupied.tax : selection.tax;
  if (shipping > snapshot.shipping - occupied.shipping || tax > snapshot.tax - occupied.tax) {
    throw new Error("Refund exceeds remaining components");
  }
  const full = selection.kind === "full";
  const requestedShipping = full ? undefined : selection.shippingPackages;
  const requestedTax = full ? undefined : selection.taxComponents;
  const shippingPackages = resolveRefundComponents({
    balances: snapshot.shippingAllocations?.map(({ packageId: id, amount }) => ({ id, amount })),
    reserved: occupied.shippingPackages?.map(({ packageId: id, amount }) => ({ id, amount })),
    requested: requestedShipping?.map(({ packageId: id, amount }) => ({ id, amount })),
    reservedTotal: occupied.shipping,
    refundTotal: shipping,
    full,
    component: "shipping",
  })?.map(({ id: packageId, amount }) => ({ packageId, amount }));
  const taxComponents = resolveRefundComponents({
    balances: snapshot.taxAllocations?.map(({ componentId: id, amount }) => ({ id, amount })),
    reserved: occupied.taxComponents?.map(({ componentId: id, amount }) => ({ id, amount })),
    requested: requestedTax?.map(({ componentId: id, amount }) => ({ id, amount })),
    reservedTotal: occupied.tax,
    refundTotal: tax,
    full,
    component: "tax",
  })?.map(({ id: componentId, amount }) => ({ componentId, amount }));
  const units: Array<{
    lineId: string;
    sellerId?: string;
    start: number;
    end: number;
    paid: number;
    commission: number;
    sellerShare: number;
  }> = [];
  const sellerAmounts = new Map<string, { recovery: bigint; commission: bigint }>();
  let total = BigInt(shipping) + BigInt(tax);
  let sellerTotal = 0n;
  const shippingOwners = new Map(
    snapshot.shippingAllocations?.map(({ packageId, sellerId }) => [packageId, sellerId]),
  );
  const taxOwners = new Map(
    snapshot.taxAllocations?.map(({ componentId, sellerId }) => [componentId, sellerId]),
  );
  for (const { sellerId, amount } of [
    ...(shippingPackages ?? []).map(({ packageId, amount }) => ({
      sellerId: shippingOwners.get(packageId),
      amount,
    })),
    ...(taxComponents ?? []).map(({ componentId, amount }) => ({
      sellerId: taxOwners.get(componentId),
      amount,
    })),
  ]) {
    if (sellerId) {
      const current = sellerAmounts.get(sellerId) ?? { recovery: 0n, commission: 0n };
      current.recovery += BigInt(amount);
      sellerTotal += BigInt(amount);
      sellerAmounts.set(sellerId, current);
    }
  }
  for (const [lineId, ranges] of lines) {
    let needed = selection.kind === "full" ? Number.MAX_SAFE_INTEGER : (requested.get(lineId) ?? 0);
    if (!needed) {
      continue;
    }
    const reservations = blocked.get(lineId) ?? [];
    let cursor = 0;
    function select(range: Range, start: number, end: number) {
      const count = Math.min(needed, end - start);
      if (!count) {
        return;
      }
      const sellerShare = marketplaceSellerUnitShare(range);
      const entry: (typeof units)[number] = {
        lineId,
        start,
        end: start + count,
        paid: range.paid,
        commission: range.commission,
        sellerShare,
      };
      if (range.sellerId) {
        entry.sellerId = range.sellerId;
        const current = sellerAmounts.get(range.sellerId) ?? { recovery: 0n, commission: 0n };
        current.recovery += BigInt(sellerShare) * BigInt(count);
        current.commission += BigInt(range.commission) * BigInt(count);
        sellerAmounts.set(range.sellerId, current);
        sellerTotal += BigInt(sellerShare) * BigInt(count);
      }
      total += BigInt(range.paid) * BigInt(count);
      units.push(entry);
      needed -= count;
    }
    for (const range of ranges) {
      let position = range.start;
      while (cursor < reservations.length && reservations[cursor].end <= position) {
        cursor++;
      }
      let index = cursor;
      while (index < reservations.length && reservations[index].start < range.end) {
        const reservation = reservations[index];
        if (reservation.start > position) {
          select(range, position, Math.min(reservation.start, range.end));
        }
        position = Math.max(position, reservation.end);
        if (position >= range.end) {
          break;
        }
        index++;
      }
      if (position < range.end) {
        select(range, position, range.end);
      }
      if (!needed) {
        break;
      }
    }
    if (selection.kind === "partial" && needed) {
      throw new Error("Refund quantity exceeds remaining units");
    }
  }
  const sellers = [...sellerAmounts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sellerId, value]) => ({
      sellerId,
      recovery: safe(value.recovery),
      commission: safe(value.commission),
    }));
  return {
    currency: snapshot.currency,
    amount: safe(total),
    shipping,
    ...(shippingPackages ? { shippingPackages } : null),
    tax,
    ...(taxComponents ? { taxComponents } : null),
    platformAdjustment: safe(total - sellerTotal),
    sellers,
    units,
  };
}

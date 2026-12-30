import { expect, it } from "vite-plus/test";
import { createMarketplaceAllocation } from "../src/marketplace-allocation.ts";

const base = {
  currency: "NGN",
  defaultCommissionBps: 3000,
  shipping: 0,
  tax: 0,
  feeBearer: "platform" as const,
  routing: "payment" as const,
  marketplaceId: "market-a",
  policyRevision: "rev1",
  lines: [
    { id: "a", sellerId: "seller-a", quantity: 1, unitAmount: 100 },
    { id: "b", sellerId: "seller-b", quantity: 1, unitAmount: 100 },
  ],
  discounts: [{ id: "discount", amount: 50, eligibleLineIds: ["a", "b"] }],
  payableAmount: 150,
};

it("freezes platform-funded discounts and gross seller shares for two sellers", () => {
  const result = createMarketplaceAllocation(base);
  expect(result.sellers).toEqual([
    { sellerId: "seller-a", amount: 70 },
    { sellerId: "seller-b", amount: 70 },
  ]);
  expect(result.platformAmount).toBe(10);
  expect(
    result.ranges.map((range) => [range.lineId, range.commission, range.paid, range.discounts]),
  ).toEqual([
    ["a", 30, 75, [{ id: "discount", amount: 25 }]],
    ["b", 30, 75, [{ id: "discount", amount: 25 }]],
  ]);
});

it("rounds aggregate commission half up with stable line and unit ties", () => {
  const result = createMarketplaceAllocation({
    ...base,
    defaultCommissionBps: 500,
    lines: [
      { id: "b", sellerId: "seller", quantity: 1, unitAmount: 105 },
      { id: "a", sellerId: "seller", quantity: 1, unitAmount: 105 },
    ],
    discounts: [],
    payableAmount: 210,
  });
  expect(result.sellers).toEqual([{ sellerId: "seller", amount: 199 }]);
  expect(result.ranges.map((range) => [range.lineId, range.commission])).toEqual([
    ["a", 6],
    ["b", 5],
  ]);
});

it("applies ordered eligibility, zero overrides and zero-paid units", () => {
  const result = createMarketplaceAllocation({
    ...base,
    defaultCommissionBps: 10_000,
    lines: [
      { id: "a", sellerId: "a", quantity: 2, unitAmount: 100, commissionBps: 0 },
      { id: "b", quantity: 1, unitAmount: 100 },
    ],
    discounts: [
      { id: "first", amount: 100, eligibleLineIds: ["a"] },
      { id: "second", amount: 100, eligibleLineIds: ["a", "b"] },
    ],
    shipping: 200,
    payableAmount: 300,
  });
  expect(result.sellers).toEqual([{ sellerId: "a", amount: 200 }]);
  expect(result.platformAmount).toBe(100);
  expect(result.ranges.map((range) => [range.lineId, range.start, range.end, range.paid])).toEqual([
    ["a", 0, 2, 25],
    ["b", 0, 1, 50],
  ]);
  const zero = createMarketplaceAllocation({
    ...base,
    defaultCommissionBps: 10_000,
    lines: [{ id: "a", sellerId: "a", quantity: 1, unitAmount: 100 }],
    discounts: [{ id: "all", amount: 100, eligibleLineIds: ["a"] }],
    payableAmount: 0,
  });
  expect(zero.ranges[0]?.paid).toBe(0);
});

it("represents large identical quantities in compact, lossless ranges", () => {
  const result = createMarketplaceAllocation({
    ...base,
    defaultCommissionBps: 500,
    lines: [{ id: "a", sellerId: "a", quantity: 1_000_000, unitAmount: 105 }],
    discounts: [{ id: "one", amount: 1, eligibleLineIds: ["a"] }],
    payableAmount: 104_999_999,
  });
  expect(result.ranges.length).toBeLessThanOrEqual(3);
  expect(result.ranges[0]).toMatchObject({ start: 0, end: 1, paid: 104, commission: 6 });
  expect(result.sellers[0]?.amount).toBe(99_750_000);
});

it("rejects negative platform remainder, excessive discounts and inconsistent totals", () => {
  for (const marketplaceId of ["", "  ", " tenant", "tenant ", "x".repeat(257)]) {
    expect(() => createMarketplaceAllocation({ ...base, marketplaceId })).toThrow();
  }
  expect(() => createMarketplaceAllocation({ ...base, defaultCommissionBps: 0 })).toThrow();
  expect(() =>
    createMarketplaceAllocation({
      ...base,
      discounts: [{ id: "x", amount: 201, eligibleLineIds: ["a", "b"] }],
    }),
  ).toThrow();
  expect(() => createMarketplaceAllocation({ ...base, payableAmount: 151 })).toThrow();
  expect(() =>
    createMarketplaceAllocation({
      ...base,
      lines: [{ id: "a", sellerId: "a", quantity: Number.MAX_SAFE_INTEGER, unitAmount: 2 }],
    }),
  ).toThrow();
});

it("matches an independently expanded unit calculation across varied small carts", () => {
  let seed = 7343;
  const random = (max: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % max;
  };
  for (let iteration = 0; iteration < 80; iteration++) {
    const lines = ["a", "b", "c"].map((id) => ({
      id,
      sellerId: id,
      quantity: 1 + random(4),
      unitAmount: 1 + random(100),
      commissionBps: random(10_001),
    }));
    const units = lines.flatMap((line) =>
      Array.from({ length: line.quantity }, (_, index) => ({
        lineId: line.id,
        index,
        original: line.unitAmount,
        rate: line.commissionBps,
        paid: line.unitAmount,
        commission: 0,
      })),
    );
    for (const line of lines) {
      const sellerUnits = units.filter((unit) => unit.lineId === line.id);
      const rounded = Math.floor(
        (line.unitAmount * line.commissionBps * line.quantity + 5000) / 10_000,
      );
      const floor = Math.floor((line.unitAmount * line.commissionBps) / 10_000);
      sellerUnits.forEach((unit, index) => {
        unit.commission = floor + (index < rounded - floor * line.quantity ? 1 : 0);
      });
    }
    const subtotal = units.reduce((sum, unit) => sum + unit.paid, 0);
    const amount = random(Math.floor(subtotal / 2) + 1);
    const ranked = units.map((unit) => ({
      unit,
      floor: Math.floor((amount * unit.paid) / subtotal),
      remainder: (amount * unit.paid) % subtotal,
    }));
    const remainder = amount - ranked.reduce((sum, row) => sum + row.floor, 0);
    ranked.sort(
      (a, b) =>
        b.remainder - a.remainder ||
        a.unit.lineId.localeCompare(b.unit.lineId) ||
        a.unit.index - b.unit.index,
    );
    ranked.forEach((row, index) => {
      row.unit.paid -= row.floor + (index < remainder ? 1 : 0);
    });
    const result = createMarketplaceAllocation({
      ...base,
      lines,
      discounts: [{ id: "d", amount, eligibleLineIds: lines.map((line) => line.id) }],
      shipping: subtotal,
      payableAmount: subtotal * 2 - amount,
    });
    const expanded = result.ranges.flatMap((range) =>
      Array.from({ length: range.end - range.start }, (_, index) => ({
        lineId: range.lineId,
        index: range.start + index,
        paid: range.paid,
        commission: range.commission,
      })),
    );
    expect(expanded).toEqual(
      units.map(({ lineId, index, paid, commission }) => ({ lineId, index, paid, commission })),
    );
  }
});

it("allocates fixed vendor earnings per unit alongside product percentage overrides", () => {
  const result = createMarketplaceAllocation({
    ...base,
    defaultVendorFixedCommission: { currency: "NGN", amount: 60 },
    lines: [
      { id: "a", sellerId: "seller", quantity: 2, unitAmount: 100 },
      { id: "b", sellerId: "seller", quantity: 1, unitAmount: 200, commissionBps: 2500 },
      {
        id: "c",
        sellerId: "seller",
        quantity: 1,
        unitAmount: 30,
        vendorFixedCommission: { currency: "NGN", amount: 60 },
      },
    ],
    discounts: [],
    payableAmount: 430,
  });
  expect(
    result.ranges.map(({ lineId, commission, vendorFixedCommissionAmount }) => [
      lineId,
      commission,
      vendorFixedCommissionAmount,
    ]),
  ).toEqual([
    ["a", 40, 60],
    ["b", 50, undefined],
    ["c", 0, 60],
  ]);
  expect(result.sellers).toEqual([{ sellerId: "seller", amount: 300 }]);
  expect(result.platformAmount).toBe(130);
});

it("rejects currency mismatches and conflicting fixed and percentage policies", () => {
  const line = { id: "a", sellerId: "seller", quantity: 1, unitAmount: 100 };
  const input = { ...base, lines: [line], discounts: [], payableAmount: 100 };
  expect(() =>
    createMarketplaceAllocation({
      ...input,
      lines: [{ ...line, vendorFixedCommission: { currency: "USD", amount: 60 } }],
    }),
  ).toThrow();
  expect(() =>
    createMarketplaceAllocation({
      ...input,
      lines: [
        { ...line, commissionBps: 1000, vendorFixedCommission: { currency: "NGN", amount: 60 } },
      ],
    }),
  ).toThrow();
});

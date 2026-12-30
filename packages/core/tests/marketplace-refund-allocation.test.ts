import { expect, it } from "vite-plus/test";
import { createMarketplaceAllocation } from "../src/marketplace-allocation.ts";
import { calculateMarketplaceRefund } from "../src/marketplace-refund-allocation.ts";

const snapshot = createMarketplaceAllocation({
  currency: "NGN",
  defaultCommissionBps: 3000,
  marketplaceId: "market-a",
  policyRevision: "v1",
  feeBearer: "platform",
  routing: "payment",
  shipping: 0,
  tax: 0,
  payableAmount: 150,
  lines: [
    { id: "a", sellerId: "seller-a", quantity: 1, unitAmount: 100 },
    { id: "b", sellerId: "seller-b", quantity: 1, unitAmount: 100 },
  ],
  discounts: [{ id: "discount", amount: 50, eligibleLineIds: ["a", "b"] }],
});
const empty = { units: [], shipping: 0, tax: 0 };

it("refunds the stored shopper share and preserves the seller's gross adjustment", () => {
  const result = calculateMarketplaceRefund(snapshot, empty, {
    kind: "partial",
    lines: [{ lineId: "a", quantity: 1 }],
    shipping: 0,
    tax: 0,
  });
  expect(result).toMatchObject({
    amount: 75,
    platformAdjustment: 5,
    sellers: [{ sellerId: "seller-a", recovery: 70, commission: 30 }],
    units: [{ lineId: "a", start: 0, end: 1, paid: 75 }],
  });
  expect(calculateMarketplaceRefund(snapshot, empty, { kind: "full" }).amount).toBe(150);
});

it("selects the lowest unreserved indexes from compact ranges and checks component limits", () => {
  const large = createMarketplaceAllocation({
    currency: "USD",
    defaultCommissionBps: 500,
    marketplaceId: "market-a",
    policyRevision: "v1",
    feeBearer: "platform",
    routing: "payment",
    shipping: 10,
    tax: 5,
    payableAmount: 105_000_014,
    lines: [{ id: "a", sellerId: "seller", quantity: 1_000_000, unitAmount: 105 }],
    discounts: [{ id: "d", amount: 1, eligibleLineIds: ["a"] }],
  });
  const result = calculateMarketplaceRefund(
    large,
    { units: [{ lineId: "a", start: 1, end: 3 }], shipping: 4, tax: 1 },
    { kind: "partial", lines: [{ lineId: "a", quantity: 2 }], shipping: 6, tax: 4 },
  );
  expect(result.units.map(({ start, end }) => [start, end])).toEqual([
    [0, 1],
    [3, 4],
  ]);
  expect(result.amount).toBe(219);
  expect(() =>
    calculateMarketplaceRefund(large, empty, {
      kind: "partial",
      lines: [{ lineId: "a", quantity: 1 }],
      shipping: 11,
      tax: 0,
    }),
  ).toThrow();
  expect(() =>
    calculateMarketplaceRefund(
      large,
      {
        units: [
          { lineId: "a", start: 1, end: 4 },
          { lineId: "a", start: 3, end: 5 },
        ],
        shipping: 0,
        tax: 0,
      },
      { kind: "full" },
    ),
  ).toThrow();
});

it("retains zero-paid unit adjustments and rejects tampered allocation snapshots", () => {
  const free = createMarketplaceAllocation({
    currency: "USD",
    defaultCommissionBps: 10_000,
    marketplaceId: "market-a",
    policyRevision: "v1",
    feeBearer: "platform",
    routing: "payment",
    shipping: 0,
    tax: 0,
    payableAmount: 0,
    lines: [{ id: "a", sellerId: "seller", quantity: 1, unitAmount: 100 }],
    discounts: [{ id: "all", amount: 100, eligibleLineIds: ["a"] }],
  });
  expect(calculateMarketplaceRefund(free, empty, { kind: "full" })).toMatchObject({
    amount: 0,
    sellers: [{ sellerId: "seller", recovery: 0, commission: 100 }],
  });
  const funded = createMarketplaceAllocation({
    currency: "USD",
    defaultCommissionBps: 3000,
    marketplaceId: "market-a",
    policyRevision: "v1",
    feeBearer: "platform",
    routing: "payment",
    shipping: 70,
    tax: 0,
    payableAmount: 70,
    lines: [{ id: "a", sellerId: "seller", quantity: 1, unitAmount: 100 }],
    discounts: [{ id: "all", amount: 100, eligibleLineIds: ["a"] }],
  });
  expect(
    calculateMarketplaceRefund(funded, empty, {
      kind: "partial",
      lines: [{ lineId: "a", quantity: 1 }],
      shipping: 0,
      tax: 0,
    }),
  ).toMatchObject({
    amount: 0,
    platformAdjustment: -70,
    sellers: [{ sellerId: "seller", recovery: 70, commission: 30 }],
  });
  expect(() =>
    calculateMarketplaceRefund(
      { ...snapshot, ranges: snapshot.ranges.map((range) => ({ ...range, paid: 1 })) },
      empty,
      { kind: "full" },
    ),
  ).toThrow();
});

it("reverses only the seller settlement supported by a seller-funded coupon", () => {
  const allocation = createMarketplaceAllocation({
    currency: "USD",
    marketplaceId: "market-a",
    policyRevision: "v1",
    defaultCommissionBps: 3000,
    feeBearer: "platform",
    routing: "fulfillment",
    shipping: 0,
    tax: 0,
    payableAmount: 250,
    lines: [
      { id: "seller-a-item", sellerId: "a", quantity: 2, unitAmount: 100 },
      { id: "seller-b-item", sellerId: "b", quantity: 1, unitAmount: 100 },
    ],
    discounts: [
      { id: "a-discount", amount: 50, eligibleLineIds: ["seller-a-item"], sellerFunded: true },
    ],
  });
  expect(allocation.sellers).toEqual([
    { sellerId: "a", amount: 105 },
    { sellerId: "b", amount: 70 },
  ]);
  const first = calculateMarketplaceRefund(allocation, empty, {
    kind: "partial",
    lines: [{ lineId: "seller-a-item", quantity: 1 }],
    shipping: 0,
    tax: 0,
  });
  expect(first).toMatchObject({
    amount: 75,
    platformAdjustment: 23,
    sellers: [{ sellerId: "a", recovery: 52, commission: 23 }],
  });
  const second = calculateMarketplaceRefund(
    allocation,
    {
      units: first.units.map(({ lineId, start, end }) => ({ lineId, start, end })),
      shipping: 0,
      tax: 0,
    },
    { kind: "partial", lines: [{ lineId: "seller-a-item", quantity: 1 }], shipping: 0, tax: 0 },
  );
  expect(second).toMatchObject({
    amount: 75,
    platformAdjustment: 22,
    sellers: [{ sellerId: "a", recovery: 53, commission: 22 }],
  });
});

it("validates fixed vendor earnings and recovers the frozen share on partial refunds", () => {
  const fixed = createMarketplaceAllocation({
    currency: "NGN",
    defaultCommissionBps: 0,
    defaultVendorFixedCommission: { currency: "NGN", amount: 60 },
    marketplaceId: "market-a",
    policyRevision: "v1",
    feeBearer: "platform",
    routing: "payment",
    shipping: 0,
    tax: 0,
    payableAmount: 300,
    lines: [{ id: "a", sellerId: "seller-a", quantity: 3, unitAmount: 100 }],
    discounts: [],
  });
  const refund = calculateMarketplaceRefund(fixed, empty, {
    kind: "partial",
    lines: [{ lineId: "a", quantity: 2 }],
    shipping: 0,
    tax: 0,
  });
  expect(refund).toMatchObject({
    amount: 200,
    sellers: [{ sellerId: "seller-a", recovery: 120, commission: 80 }],
  });
  expect(() =>
    calculateMarketplaceRefund(
      {
        ...fixed,
        ranges: fixed.ranges.map((range) => ({ ...range, vendorFixedCommissionAmount: 70 })),
      },
      empty,
      { kind: "full" },
    ),
  ).toThrow();
});

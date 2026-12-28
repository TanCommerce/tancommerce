import { expect, it } from "vite-plus/test";
import { allocateStockPools } from "../src/stock-pool-allocation.ts";

it("shares available units across variations and allocates backorders in request order", () => {
  const requests = [
    { variantId: "red", stockKey: "product", quantity: 2, available: 3, backorders: "notify" },
    { variantId: "blue", stockKey: "product", quantity: 2, available: 3, backorders: "notify" },
  ] as const;
  expect(allocateStockPools(requests)).toEqual([
    { variantId: "red", reservedQuantity: 2, backorderedQuantity: 0, backorders: "notify" },
    { variantId: "blue", reservedQuantity: 1, backorderedQuantity: 1, backorders: "notify" },
  ]);
  expect(
    allocateStockPools(requests.map((request) => ({ ...request, backorders: "no" }))),
  ).toBeNull();
});

it("keeps independent and untracked pools separate and rejects inconsistent input", () => {
  const request = {
    variantId: "red",
    stockKey: "red",
    quantity: 2,
    available: null,
    backorders: "no",
  } as const;
  expect(allocateStockPools([request])?.[0].reservedQuantity).toBe(2);
  expect(allocateStockPools([request, request])).toBeNull();
  expect(allocateStockPools([request, { ...request, variantId: "blue", available: 2 }])).toBeNull();
  expect(allocateStockPools([{ ...request, quantity: -1 }])).toBeNull();
});

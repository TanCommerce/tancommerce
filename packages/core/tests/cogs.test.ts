import { describe, expect, it } from "vite-plus/test";
import {
  attachOrderCostSnapshot,
  buildOrderCostSnapshot,
  summarizeOrderCosts,
} from "../src/cogs.ts";

const orderId = "order-1";

function refundEntry(input: {
  requestId: string;
  status: "recorded" | "provider_pending" | "provider_failed";
  quantity: number;
}) {
  return {
    requestId: input.requestId,
    digest: "a".repeat(64),
    actor: "staff-1",
    amount: 100,
    currency: "USD",
    method: input.status === "recorded" ? ("manual" as const) : ("stripe" as const),
    ...(input.status === "recorded" ? { externalReference: `refund-${input.requestId}` } : null),
    status: input.status,
    createdAt: 1,
    components: {
      items: [
        {
          variantId: "v-small",
          quantity: input.quantity,
          amount: 100,
          taxAmount: 0,
          taxes: [],
        },
      ],
      fees: [],
    },
  };
}

describe("WooCommerce core COGS order snapshot", () => {
  it("uses a variant cost override or inherits the product cost", () => {
    const snapshot = buildOrderCostSnapshot({
      currency: "USD",
      items: [
        { variantId: "v-small", quantity: 2 },
        { variantId: "v-large", quantity: 1 },
      ],
      variants: [
        { id: "v-small", doc: { product: "p1", costOverrideEnabled: false, costCents: 0 } },
        {
          id: "v-large",
          doc: { product: "p1", costOverrideEnabled: true, costCents: 250 },
        },
      ],
      products: [{ id: "p1", doc: { costCents: 120 } }],
    });

    expect(snapshot).toEqual({
      version: 1,
      currency: "USD",
      items: [
        { variantId: "v-small", quantity: 2, unitCostAmount: 120 },
        { variantId: "v-large", quantity: 1, unitCostAmount: 250 },
      ],
    });
  });

  it("retains an explicit zero cost and marks malformed costs unknown", () => {
    const snapshot = buildOrderCostSnapshot({
      currency: "USD",
      items: [
        { variantId: "v-small", quantity: 1 },
        { variantId: "v-large", quantity: 1 },
      ],
      variants: [
        { id: "v-small", doc: { product: "p1", costOverrideEnabled: true, costCents: 0 } },
        { id: "v-large", doc: { product: "p2" } },
      ],
      products: [
        { id: "p1", doc: { costCents: 20 } },
        { id: "p2", doc: { costCents: "not-money" } },
      ],
    });

    expect(snapshot.items).toEqual([
      { variantId: "v-small", quantity: 1, unitCostAmount: 0 },
      { variantId: "v-large", quantity: 1, unitCostAmount: null },
    ]);
  });

  it("copies a checkout-time cost snapshot onto order lines without changing the price", () => {
    const snapshot = buildOrderCostSnapshot({
      currency: "USD",
      items: [{ variantId: "v-small", quantity: 2 }],
      variants: [{ id: "v-small", doc: { product: "p1" } }],
      products: [{ id: "p1", doc: { costCents: 120 } }],
    });

    expect(
      attachOrderCostSnapshot(
        [{ variantId: "v-small", quantity: 2, unitAmount: 900 }],
        snapshot,
        "USD",
      ),
    ).toEqual([{ variantId: "v-small", quantity: 2, unitAmount: 900, unitCostAmount: 120 }]);
    expect(
      attachOrderCostSnapshot([{ variantId: "v-small", quantity: 2 }], undefined, "USD"),
    ).toEqual([{ variantId: "v-small", quantity: 2 }]);
    expect(() =>
      attachOrderCostSnapshot([{ variantId: "v-small", quantity: 2 }], snapshot, "EUR"),
    ).toThrow(/snapshot is unavailable/i);
  });

  it("deducts COGS for recorded item refunds and ignores unconfirmed refunds", () => {
    const items = [
      { variantId: "v-small", quantity: 2, unitAmount: 900, unitCostAmount: 120 },
      { variantId: "v-large", quantity: 1, unitAmount: 1200, unitCostAmount: 250 },
    ];
    const result = summarizeOrderCosts({
      orderId,
      items,
      refundLedger: {
        orderId,
        entries: [
          refundEntry({
            requestId: "00000000-0000-4000-8000-000000000001",
            status: "recorded",
            quantity: 1,
          }),
          refundEntry({
            requestId: "00000000-0000-4000-8000-000000000002",
            status: "provider_pending",
            quantity: 1,
          }),
        ],
      },
    });

    expect(result.costTotal).toBe(370);
    expect(result.refundedCostTotal).toBe(120);
    expect(result.items[0]).toEqual({
      variantId: "v-small",
      quantity: 2,
      unitAmount: 900,
      unitCostAmount: 120,
      refundedQuantity: 1,
      costAmount: 120,
      refundedCostAmount: 120,
    });
  });

  it("does not report a partial total when a historical line has no known cost", () => {
    const result = summarizeOrderCosts({
      orderId,
      items: [
        { variantId: "v-small", quantity: 1, unitAmount: 900, unitCostAmount: 120 },
        { variantId: "v-large", quantity: 1, unitAmount: 1200 },
      ],
      refundLedger: { orderId, entries: [] },
    });

    expect(result.costTotal).toBeNull();
    expect(result.items.map(({ costAmount }) => costAmount)).toEqual([120, null]);
  });

  it("rejects a refund allocation that exceeds the saved order quantity", () => {
    expect(() =>
      summarizeOrderCosts({
        orderId,
        items: [{ variantId: "v-small", quantity: 1, unitAmount: 900, unitCostAmount: 120 }],
        refundLedger: {
          orderId,
          entries: [
            refundEntry({
              requestId: "00000000-0000-4000-8000-000000000003",
              status: "recorded",
              quantity: 2,
            }),
          ],
        },
      }),
    ).toThrow(/order cost/i);
  });
});

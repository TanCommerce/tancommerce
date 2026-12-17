import { expect, it } from "vite-plus/test";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { loadShippingMethodsForZone } from "../src/index.ts";
import { shippingMethodCollection } from "../src/collections/index.ts";

function storedMethod(
  id: string,
  doc: IndexedDocumentRecord["doc"],
  overrides: Partial<IndexedDocumentRecord> = {},
): IndexedDocumentRecord {
  return {
    collection: shippingMethodCollection.name,
    id,
    doc,
    updatedAt: "2026-12-16T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: null,
    title: id,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
    ...overrides,
  };
}

it("loads only enabled methods for one zone and orders them without exposing private fields", async () => {
  const rows = Array.from({ length: 102 }, (_, index) => {
    const id = `bulk-${String(index).padStart(3, "0")}`;
    return storedMethod(id, {
      name: id,
      zone: "zone-a",
      type: "flat",
      order: index + 10,
      flatRateAmountMinor: index + 100,
      flatRateCurrency: "USD",
      enabled: true,
    });
  });
  rows.push(
    storedMethod("legacy", { name: "Legacy free", zone: "zone-a", type: "free" }),
    storedMethod(
      "private",
      {
        name: "Private pickup",
        zone: "zone-a",
        type: "pickup",
        order: 0,
        enabled: true,
        internalSecret: "must-not-leak",
      },
      { published: false },
    ),
    storedMethod("tie-b", {
      name: "Tie B",
      zone: "zone-a",
      type: "weight",
      order: 0,
      enabled: true,
    }),
    storedMethod("disabled", {
      name: "Disabled",
      zone: "zone-a",
      type: "flat",
      order: 0,
      enabled: false,
    }),
    storedMethod("wrong-zone", {
      name: "Wrong zone",
      zone: "zone-b",
      type: "flat",
      order: 0,
      enabled: true,
    }),
    storedMethod(
      "deleted",
      {
        name: "Deleted",
        zone: "zone-a",
        type: "flat",
        order: 0,
        enabled: true,
      },
      { deletedAt: "2026-12-16T00:00:00.000Z" },
    ),
  );

  const requests: Array<Parameters<StorageOps["queryDocuments"]>[0]> = [];
  const storage: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments(query) {
      requests.push(query);
      const ordered = rows.toSorted((left, right) => left.id.localeCompare(right.id));
      const offset = query.offset ?? 0;
      const limit = query.limit ?? ordered.length;
      return { items: ordered.slice(offset, offset + limit), total: ordered.length };
    },
  };

  const methods = await loadShippingMethodsForZone("zone-a", storage);

  expect(methods).toHaveLength(105);
  expect(methods.slice(0, 4)).toEqual([
    {
      id: "legacy",
      name: "Legacy free",
      zoneId: "zone-a",
      type: "free",
      taxStatus: "taxable",
      order: 0,
    },
    {
      id: "private",
      name: "Private pickup",
      zoneId: "zone-a",
      type: "pickup",
      taxStatus: "taxable",
      order: 0,
    },
    {
      id: "tie-b",
      name: "Tie B",
      zoneId: "zone-a",
      type: "weight",
      taxStatus: "taxable",
      order: 0,
    },
    {
      id: "bulk-000",
      name: "bulk-000",
      zoneId: "zone-a",
      type: "flat",
      taxStatus: "taxable",
      order: 10,
      flatRateAmountMinor: 100,
      flatRateCurrency: "USD",
    },
  ]);
  expect(methods.some((method) => method.id === "disabled" || method.id === "wrong-zone")).toBe(
    false,
  );
  expect(methods.some((method) => method.id === "deleted")).toBe(false);
  expect(JSON.stringify(methods)).not.toContain("must-not-leak");
  expect(
    requests.map(({ collections, offset, limit, publishedOnly, sort }) => [
      collections,
      offset,
      limit,
      publishedOnly,
      sort,
    ]),
  ).toEqual([
    [["shipping_method"], 0, 100, false, { field: "id", dir: "asc" }],
    [["shipping_method"], 100, 100, false, { field: "id", dir: "asc" }],
  ]);
});

it("defaults legacy shipping methods to taxable and exposes none only to trusted server code", async () => {
  const methods = await loadShippingMethodsForZone("zone-a", {
    async queryDocuments() {
      return {
        items: [
          storedMethod("legacy", {
            name: "Legacy delivery",
            zone: "zone-a",
            type: "flat",
            flatRateCurrency: "USD",
            enabled: true,
          }),
          storedMethod("tax-free", {
            name: "Tax-free delivery",
            zone: "zone-a",
            type: "flat",
            flatRateCurrency: "USD",
            taxStatus: "none",
            enabled: true,
          }),
        ],
        total: 2,
      };
    },
  });

  expect(methods.map(({ id, taxStatus }) => [id, taxStatus])).toEqual([
    ["legacy", "taxable"],
    ["tax-free", "none"],
  ]);

  await expect(
    loadShippingMethodsForZone("zone-a", {
      async queryDocuments() {
        return {
          items: [
            storedMethod("invalid", {
              name: "Invalid delivery",
              zone: "zone-a",
              type: "flat",
              flatRateCurrency: "USD",
              taxStatus: "exempt",
              enabled: true,
            }),
          ],
          total: 1,
        };
      },
    }),
  ).rejects.toThrow("Shipping-method configuration is invalid.");
});

it("loads an optional fixed pickup charge and requires its currency when non-zero", async () => {
  const methods = await loadShippingMethodsForZone("zone-a", {
    async queryDocuments() {
      return {
        items: [
          storedMethod("free-pickup", {
            name: "Store pickup",
            zone: "zone-a",
            type: "pickup",
            enabled: true,
          }),
          storedMethod("paid-pickup", {
            name: "Paid pickup",
            zone: "zone-a",
            type: "pickup",
            pickupCostMinor: 425,
            pickupCurrency: "USD",
            enabled: true,
          }),
        ],
        total: 2,
      };
    },
  });

  expect(methods).toMatchObject([
    { id: "free-pickup", type: "pickup", taxStatus: "taxable" },
    {
      id: "paid-pickup",
      type: "pickup",
      taxStatus: "taxable",
      pickupCostMinor: 425,
      pickupCurrency: "USD",
    },
  ]);
  expect(methods[0]).not.toHaveProperty("pickupCostMinor");

  await expect(
    loadShippingMethodsForZone("zone-a", {
      async queryDocuments() {
        return {
          items: [
            storedMethod("missing-currency", {
              name: "Invalid paid pickup",
              zone: "zone-a",
              type: "pickup",
              pickupCostMinor: 425,
              enabled: true,
            }),
          ],
          total: 1,
        };
      },
    }),
  ).rejects.toThrow("Shipping-method configuration is invalid.");
});

it("rejects an unsupported configured pickup currency", async () => {
  await expect(
    loadShippingMethodsForZone("zone-a", {
      async queryDocuments() {
        return {
          items: [
            storedMethod("invalid-currency", {
              name: "Invalid pickup",
              zone: "zone-a",
              type: "pickup",
              pickupCostMinor: 425,
              pickupCurrency: "ZZZ",
              enabled: true,
            }),
          ],
          total: 1,
        };
      },
    }),
  ).rejects.toThrow("Shipping-method configuration is invalid.");
});

it("fails closed for malformed enabled methods in the selected zone", async () => {
  await expect(
    loadShippingMethodsForZone("zone-a", {
      async queryDocuments() {
        return {
          items: [
            storedMethod("bad", {
              name: "Invalid method",
              zone: "zone-a",
              type: "carrier-plugin-without-an-adapter",
              order: -1,
              enabled: true,
            }),
          ],
          total: 1,
        };
      },
    }),
  ).rejects.toThrow("Shipping-method configuration is invalid.");
});

it("fails closed when an enabled flat rate has an invalid cost or missing currency", async () => {
  for (const [id, flatRateAmountMinor, flatRateCurrency] of [
    ["negative-cost", -1, "USD"],
    ["missing-currency", 100, undefined],
  ] as const) {
    await expect(
      loadShippingMethodsForZone("zone-a", {
        async queryDocuments() {
          return {
            items: [
              storedMethod(id, {
                name: "Invalid flat rate",
                zone: "zone-a",
                type: "flat",
                flatRateAmountMinor,
                ...(flatRateCurrency ? { flatRateCurrency } : null),
                enabled: true,
              }),
            ],
            total: 1,
          };
        },
      }),
    ).rejects.toThrow("Shipping-method configuration is invalid.");
  }
});

it("loads fixed shipping-class costs and rejects malformed or unpriced class rules", async () => {
  const valid = await loadShippingMethodsForZone("zone-a", {
    async queryDocuments() {
      return {
        items: [
          storedMethod("class-rate", {
            name: "Class rate",
            zone: "zone-a",
            type: "flat",
            flatRateAmountMinor: 500,
            flatRateCurrency: "USD",
            flatRateNoClassAmountMinor: 200,
            flatRateClassCalculation: "order",
            flatRateClassCosts: [{ shippingClassId: "heavy", amountMinor: 1000 }],
            enabled: true,
          }),
        ],
        total: 1,
      };
    },
  });
  expect(valid[0]).toMatchObject({
    id: "class-rate",
    flatRateNoClassAmountMinor: 200,
    flatRateClassCalculation: "order",
    flatRateClassCosts: [{ shippingClassId: "heavy", amountMinor: 1000 }],
  });

  const invalidMethods = [
    storedMethod("missing-currency", {
      name: "Class rate without currency",
      zone: "zone-a",
      type: "flat",
      flatRateAmountMinor: 0,
      flatRateClassCosts: [{ shippingClassId: "heavy", amountMinor: 1000 }],
      enabled: true,
    }),
    storedMethod("duplicate-class", {
      name: "Duplicate class rate",
      zone: "zone-a",
      type: "flat",
      flatRateAmountMinor: 0,
      flatRateCurrency: "USD",
      flatRateClassCosts: [
        { shippingClassId: "heavy", amountMinor: 1000 },
        { shippingClassId: "heavy", amountMinor: 500 },
      ],
      enabled: true,
    }),
  ];
  for (const method of invalidMethods) {
    await expect(
      loadShippingMethodsForZone("zone-a", {
        async queryDocuments() {
          return {
            items: [method],
            total: 1,
          };
        },
      }),
    ).rejects.toThrow("Shipping-method configuration is invalid.");
  }
});

it("preserves supported quantity, fee, and weight formulas for checkout classification", async () => {
  const methods = await loadShippingMethodsForZone("zone-a", {
    async queryDocuments() {
      return {
        items: [
          storedMethod("formula", {
            name: "Formula rate",
            zone: "zone-a",
            type: "flat",
            flatRateAmountMinor: 0,
            flatRateCostExpression: "10,50 + (2,25 * [qty])",
            flatRateNoClassAmountMinor: 0,
            flatRateNoClassCostExpression: '[fee percent="10,5" min_fee="2,50"]',
            flatRateClassCosts: [{ shippingClassId: "heavy", expression: "1,5 + [qty]" }],
            flatRateCurrency: "USD",
            enabled: true,
          }),
          storedMethod("weight", {
            name: "Weight formula",
            zone: "zone-a",
            type: "flat",
            flatRateAmountMinor: 0,
            flatRateCostExpression: "2 * [weight]",
            flatRateCurrency: "USD",
            enabled: true,
          }),
        ],
        total: 2,
      };
    },
  });

  expect(methods).toMatchObject([
    {
      id: "formula",
      flatRateCostExpression: "10,50 + (2,25 * [qty])",
      flatRateNoClassCostExpression: '[fee percent="10,5" min_fee="2,50"]',
      flatRateClassCosts: [{ shippingClassId: "heavy", expression: "1,5 + [qty]" }],
    },
    { id: "weight", flatRateCostExpression: "2 * [weight]" },
  ]);
});

it("fails closed when method storage is unavailable or the zone input is invalid", async () => {
  await expect(
    loadShippingMethodsForZone("zone-a", {
      async queryDocuments() {
        throw new Error("storage failure");
      },
    }),
  ).rejects.toThrow("Shipping methods are unavailable.");

  await expect(
    loadShippingMethodsForZone("  ", {
      async queryDocuments() {
        return { items: [], total: 0 };
      },
    }),
  ).rejects.toThrow("Shipping zone ID is invalid.");
});

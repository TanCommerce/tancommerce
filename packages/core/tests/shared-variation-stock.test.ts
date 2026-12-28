import { randomUUID } from "node:crypto";
import { commitDocument, getAs, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { stockReportPage } from "../src/stock-report.ts";
import { allocateStock } from "../src/checkout-settlement.ts";
import { readReservation, readStockReservations } from "../src/checkout-store.ts";
import { restoreStockPools } from "../src/stock-pool-restock.ts";
import { restockOrderRefundItems } from "../src/order-refund-restock.ts";
import {
  confirm,
  context,
  getQuoteVersion,
  otherShopper,
  owner,
  setItem,
} from "./checkout-fixture.ts";

async function seed(priceCents: number, backorders: "no" | "notify" = "no") {
  await commitDocument("product", "shared", {
    title: "Shared",
    productType: "variable",
    published: true,
    sharedStockEnabled: true,
    sharedStockQuantity: 3,
    backorders,
  });
  for (const id of ["shared-red", "shared-blue"]) {
    await commitDocument("product_variant", id, {
      product: "shared",
      sku: id,
      currency: "USD",
      priceCents,
      inventory: 99,
      trackInventory: true,
      stockSource: "product",
      published: true,
      isActive: true,
    });
  }
}

it("prevents sibling variations from reserving the same shared units", async () => {
  await seed(100);
  expect((await setItem(owner, "shared-red", 2)).status).toBe(200);
  expect((await setItem(otherShopper, "shared-blue", 2)).status).toBe(200);
  const first = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(first.status).toBe(200);
  const second = await confirm(otherShopper, await getQuoteVersion(otherShopper), randomUUID());
  expect(second.status).toBe(409);
}, 45_000);

it("reduces a shared product once for multiple zero-total variations", async () => {
  await seed(0);
  expect((await setItem(owner, "shared-red", 1)).status).toBe(200);
  expect((await setItem(owner, "shared-blue", 2)).status).toBe(200);
  const result = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(result.status).toBe(200);
  const product = await getAs(context, { collection: "product", id: "shared" });
  expect(product?.doc.sharedStockQuantity).toBe(0);
  const variant = await getAs(context, { collection: "product_variant", id: "shared-red" });
  expect(variant?.doc.inventory).toBe(99);
}, 45_000);

it("settles and restores the original shared owner for a paid checkout", async () => {
  await seed(100);
  expect((await setItem(owner, "shared-red", 1)).status).toBe(200);
  expect((await setItem(owner, "shared-blue", 2)).status).toBe(200);
  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(response.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await response.json());
  const storage = await getStorage();
  const attempt = await storage.getDocument("checkout_attempt", result.id);
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  const reservation = readReservation(attempt.doc);
  const snapshots = readStockReservations(reservation);
  expect(snapshots.map(({ stockProductId }) => stockProductId)).toEqual(["shared", "shared"]);
  const allocation = await storage.transaction((tx) =>
    allocateStock(tx, result.id, reservation.quote.items, snapshots),
  );
  expect(allocation?.allocatedVariants).toHaveLength(2);
  expect(
    (await getAs(context, { collection: "product", id: "shared" }))?.doc.sharedStockQuantity,
  ).toBe(0);
  await storage.transaction((tx) =>
    restoreStockPools(
      tx,
      new Map([
        ["shared-red", 1],
        ["shared-blue", 2],
      ]),
      snapshots,
      "test",
    ),
  );
  expect(
    (await getAs(context, { collection: "product", id: "shared" }))?.doc.sharedStockQuantity,
  ).toBe(3);
}, 45_000);

it("reports shared stock from the product and rejects invalid stock owners", async () => {
  await seed(100, "notify");
  const storage = await getStorage();
  const report = await stockReportPage({
    storage,
    filter: "all",
    search: "shared",
    limit: 10,
    lowStockThreshold: 5,
    outOfStockThreshold: 0,
  });
  expect(report.items).toHaveLength(2);
  expect(
    report.items.every((item) => item.stockProductId === "shared" && item.quantity === 3),
  ).toBe(true);
  await commitDocument("product", "shared", {
    title: "Shared",
    productType: "variable",
    published: true,
    sharedStockEnabled: false,
    sharedStockQuantity: 3,
  });
  expect((await setItem(owner, "shared-red", 1)).status).toBeGreaterThanOrEqual(400);
}, 45_000);

it("allocates shared backorders across variations without reducing independent stock", async () => {
  await seed(0, "notify");
  await commitDocument("product_variant", "independent", {
    product: "shared",
    sku: "INDEPENDENT",
    currency: "USD",
    priceCents: 0,
    inventory: 4,
    trackInventory: true,
    stockSource: "variant",
    published: true,
    isActive: true,
  });
  expect((await setItem(owner, "shared-red", 2)).status).toBe(200);
  expect((await setItem(owner, "shared-blue", 2)).status).toBe(200);
  expect((await setItem(owner, "independent", 1)).status).toBe(200);
  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(response.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await response.json());
  const order = await getAs(context, { collection: "order", id: result.id });
  expect(order?.doc.items).toMatchObject([
    { variantId: "shared-red", quantity: 2 },
    { variantId: "shared-blue", quantity: 2, backorderedQuantity: 1 },
    { variantId: "independent", quantity: 1 },
  ]);
  expect(
    (await getAs(context, { collection: "product", id: "shared" }))?.doc.sharedStockQuantity,
  ).toBe(0);
  expect(
    (await getAs(context, { collection: "product_variant", id: "independent" }))?.doc.inventory,
  ).toBe(3);
}, 45_000);

it("refuses settlement if a held variation changes its stock owner", async () => {
  await seed(100);
  expect((await setItem(owner, "shared-red", 1)).status).toBe(200);
  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await response.json());
  const storage = await getStorage();
  const attempt = await storage.getDocument("checkout_attempt", result.id);
  const variant = await storage.getDocument("product_variant", "shared-red");
  if (!attempt || !variant) {
    throw new Error("Missing checkout records.");
  }
  await commitDocument("product_variant", variant.id, { ...variant.doc, stockSource: "variant" });
  const reservation = readReservation(attempt.doc);
  expect(
    await storage.transaction((tx) =>
      allocateStock(tx, result.id, reservation.quote.items, readStockReservations(reservation)),
    ),
  ).toBeNull();
  expect(
    (await getAs(context, { collection: "product", id: "shared" }))?.doc.sharedStockQuantity,
  ).toBe(3);
}, 45_000);

function refundComponent(quantity: number) {
  return {
    items: [{ variantId: "shared-red", quantity, amount: quantity * 100, taxAmount: 0, taxes: [] }],
    fees: [],
  };
}

it("restocks only allocated units across partial refunds of backorders", async () => {
  await seed(100, "notify");
  const storage = await getStorage();
  const product = await storage.getDocument("product", "shared");
  if (!product) {
    throw new Error("Missing product.");
  }
  await commitDocument("product", "shared", { ...product.doc, sharedStockQuantity: 0 });
  const input = {
    orderItems: [{ variantId: "shared-red", quantity: 4, backorderedQuantity: 1 }],
    completedEffects: ["inventory:shared-red"],
    stockReservations: [
      {
        variantId: "shared-red",
        stockProductId: "shared",
        reservedQuantity: 3,
        backorderedQuantity: 1,
        backorders: "notify" as const,
      },
    ],
    actor: "test",
  };
  await storage.transaction((transaction) =>
    restockOrderRefundItems({
      ...input,
      transaction,
      components: refundComponent(2),
      previousRestocks: [],
    }),
  );
  await storage.transaction((transaction) =>
    restockOrderRefundItems({
      ...input,
      transaction,
      components: refundComponent(2),
      previousRestocks: [refundComponent(2)],
    }),
  );
  expect((await storage.getDocument("product", "shared"))?.doc.sharedStockQuantity).toBe(3);
  await expect(
    storage.transaction((transaction) =>
      restockOrderRefundItems({
        ...input,
        transaction,
        components: refundComponent(1),
        previousRestocks: [refundComponent(2), refundComponent(2)],
      }),
    ),
  ).rejects.toThrow();
}, 45_000);

import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getAs,
  publicContext,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { orderRefundLedgerSchema } from "../src/order-refund-ops.ts";

let root: string | undefined;

function openStore(dataDir: string) {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
}

afterEach(async () => {
  await closeStore();
  if (root) {
    await rm(root, { recursive: true, force: true });
  }
});

it("restores a closed local CMS store without publishing private order data", async () => {
  root = await mkdtemp(join(tmpdir(), "tancommerce-restore-"));
  const source = join(root, "source");
  const backup = join(root, "backup");
  const restored = join(root, "restored");
  openStore(source);
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-blue", {
    product: "mug",
    sku: "MUG-BLUE",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
  });
  await commitDocument("order", "order-1", {
    checkoutAttemptId: "attempt-1",
    orderNumber: "TC-1",
    customerEmail: "private@example.test",
    amount: 1200,
    currency: "USD",
    items: [{ variantId: "mug-blue", quantity: 1 }],
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    fulfillmentStatus: "ready",
    refundedAmount: 200,
    refundLedger: orderRefundLedgerSchema.parse({
      orderId: "order-1",
      entries: [
        {
          requestId: "00000000-0000-4000-8000-000000000001",
          digest: "a".repeat(64),
          actor: "staff",
          amount: 200,
          currency: "USD",
          method: "manual",
          externalReference: "receipt-1",
          status: "recorded",
          createdAt: 1_700_000_000_000,
        },
      ],
    }),
    published: false,
  });
  await closeStore();
  await cp(source, backup, { recursive: true });
  await cp(backup, restored, { recursive: true });
  openStore(restored);
  const context = systemContext("verify local restore rehearsal");
  const [product, variant, order] = await Promise.all([
    getAs(context, { collection: "product", id: "mug" }),
    getAs(context, { collection: "product_variant", id: "mug-blue" }),
    getAs(context, { collection: "order", id: "order-1" }),
  ]);
  expect(product?.doc).toMatchObject({ title: "Mug", published: true });
  expect(variant?.doc).toMatchObject({ sku: "MUG-BLUE", priceCents: 1200, inventory: 3 });
  expect(order?.doc).toMatchObject({
    orderNumber: "TC-1",
    amount: 1200,
    currency: "USD",
    status: "partially_refunded",
    refundedAmount: 200,
    published: false,
  });
  const publicOrder = await getAs(publicContext(), { collection: "order", id: "order-1" });
  expect(publicOrder).toBeNull();
  expect(orderRefundLedgerSchema.parse(order?.doc.refundLedger).entries[0]?.amount).toBe(200);
  await closeStore();
  openStore(source);
  const original = await getAs(context, { collection: "order", id: "order-1" });
  expect(original?.doc.refundLedger).toEqual(order?.doc.refundLedger);
}, 60_000);

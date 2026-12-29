import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import { starterOrderAdministration } from "../src/order-administration.server.ts";

const origin = "https://profit-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-profit-host-"));
async function report(staff, startDate = "2026-12-20", endDate = "2026-12-20") {
  const url = new URL("/api/cms/v1/ops/tancommerceGetOrderProfitReport", origin);
  url.searchParams.set("input", JSON.stringify({ startDate, endDate }));
  return createCmsApiHandler()(
    new Request(url, {
      headers: staff ? { cookie: "staff=admin" } : {},
    }),
  );
}

try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => null,
        orderAdministration: starterOrderAdministration,
      }),
    ],
  });
  const base = {
    checkoutAttemptId: "checkout-profit",
    placedAt: "2026-12-20T10:00:00.000Z",
    orderNumber: "TC-profit",
    customerEmail: "buyer@example.test",
    amount: 4500,
    currency: "USD",
    items: [{ variantId: "blue", quantity: 2, unitAmount: 2500, unitCostAmount: 1000 }],
    status: "paid",
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    published: false,
  };
  await commitDocument("order", "profit-known", {
    ...base,
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 500 },
      coupon: { discount: 500, lineDiscounts: [{ variantId: "blue", amount: 500 }] },
    },
  });
  await commitDocument("order", "profit-no-sales", {
    ...base,
    checkoutAttemptId: "checkout-no-sales",
    orderNumber: "TC-no-sales",
  });
  await commitDocument("order", "profit-outside", {
    ...base,
    checkoutAttemptId: "checkout-outside",
    orderNumber: "TC-outside",
    placedAt: "2026-12-21T10:00:00.000Z",
  });
  assert.notEqual((await report(false)).status, 200);
  const response = await report(true);
  assert.equal(response.status, 200, await response.clone().text());
  const { result } = await response.json();
  assert.equal(result.complete, false);
  assert.deepEqual(result.totalsByCurrency, [
    {
      currency: "USD",
      orders: 2,
      ordersMissingSales: 1,
      ordersMissingCost: 0,
      netSales: null,
      costOfGoods: 4000,
      grossProfit: null,
    },
  ]);
  assert.ok(!JSON.stringify(result).includes("buyer@example.test"));
  assert.notEqual((await report(true, "2026-12-21", "2026-12-20")).status, 200);
  process.stdout.write("Order profit CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

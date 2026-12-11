import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { handleDemoInventoryReset, resetDemoInventory } from "../src/demo-inventory.ts";
import { cmsOperation, confirmCart, origin } from "./checkout-host-fixture.ts";
import { addToCart } from "../src/checkout-host.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const context = systemContext("check demo inventory reset");
async function stock(id: string) {
  return (await getAs(context, { collection: "product_variant", id, populate: false }))?.doc
    .inventory;
}
async function cart(quantity: number) {
  const response = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({
        variantId: "demo-stoneware-mug-sand",
        quantity: String(quantity),
      }),
    }),
  );
  expect(response.status).toBe(303);
  return z.string().parse(response.headers.get("set-cookie")).split(";")[0];
}
const request = (token: string) =>
  new Request("https://demo.example/internal/demo/reset", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });

it("replenishes only the in-stock demo variants and preserves higher stock", async () => {
  const common = {
    product: "mug",
    currency: "USD",
    priceCents: 2400,
    isActive: true,
    published: true,
  };
  await commitDocument("product_variant", "demo-stoneware-mug-sand", {
    ...common,
    sku: "DEMO-MUG-SAND",
    inventory: 0,
  });
  await commitDocument("product_variant", "demo-stoneware-mug-slate", {
    ...common,
    sku: "DEMO-MUG-SLATE",
    inventory: 0,
  });
  await commitDocument("product_variant", "demo-coffee-dripper-default", {
    ...common,
    sku: "DEMO-DRIPPER",
    inventory: 30,
  });
  await resetDemoInventory();
  expect(await stock("demo-stoneware-mug-sand")).toBe(6);
  expect(await stock("demo-stoneware-mug-slate")).toBe(0);
  expect(await stock("demo-coffee-dripper-default")).toBe(30);
  expect(await stock("sand")).toBe(1);
}, 30_000);

it("does not change inventory on an untracked demo variant", async () => {
  await commitDocument("product_variant", "demo-stoneware-mug-sand", {
    product: "mug",
    currency: "USD",
    priceCents: 2400,
    isActive: true,
    published: true,
    sku: "DEMO-MUG-SAND",
    inventory: 0,
    trackInventory: false,
    stockStatus: "in_stock",
  });
  await resetDemoInventory();
  expect(await stock("demo-stoneware-mug-sand")).toBe(0);
}, 30_000);

it("keeps an active reservation effective when demo inventory is replenished", async () => {
  await commitDocument("product_variant", "demo-stoneware-mug-sand", {
    product: "mug",
    currency: "USD",
    priceCents: 2400,
    isActive: true,
    published: true,
    sku: "DEMO-MUG-SAND",
    inventory: 6,
  });
  const first = await cart(6);
  await confirmCart(first);
  await resetDemoInventory();
  const second = await cart(1);
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await (await cmsOperation("tancommerceGetCheckoutQuote", {}, second)).json());
  const response = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: quote.result.version, requestId: randomUUID() },
    second,
    "POST",
  );
  expect(response.status).toBe(409);
}, 30_000);

it("only allows an authenticated test-mode demo to run the reset", async () => {
  const secret = "test-demo-inventory-secret-at-least-32-bytes";
  expect((await handleDemoInventoryReset(request(secret))).status).toBe(404);
  vi.stubEnv("TANCOMMERCE_DEMO_RESET_SECRET", secret);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_do-not-use");
  expect((await handleDemoInventoryReset(request(secret))).status).toBe(404);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_demo");
  expect((await handleDemoInventoryReset(request("wrong"))).status).toBe(403);
  expect((await handleDemoInventoryReset(request(secret))).status).toBe(204);
}, 30_000);

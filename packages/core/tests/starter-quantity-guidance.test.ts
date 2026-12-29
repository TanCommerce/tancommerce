import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { minMaxQuantity, minMaxQuantityCms } from "../../min-max-quantity/src/index.ts";
import { cmsCheckoutRequest } from "../../starter/src/checkout-host.ts";
import { createStorefrontCms } from "../../starter/src/checkout-server.ts";
import {
  loadOrderQuantityGuidance,
  loadQuantityGuidance,
} from "../../starter/src/quantity-guidance.server.ts";
import { quantityGuidanceLines } from "../../starter/src/quantity-guidance.ts";

let directory: string | undefined;
afterEach(async () => {
  await closeStore();
  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
  directory = undefined;
});

it("loads public Min/Max guidance only when its CMS and validation extensions are registered", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-quantity-guidance-"));
  directory = dataDir;
  createStorefrontCms({
    dataDir,
    resolveShopperOwner: () => "shopper",
    commercePlugins: [minMaxQuantityCms()],
    validationExtensions: [
      minMaxQuantity({
        resolveOrderValue: async ({ items }) =>
          items.map((item) => ({
            variantId: item.variantId,
            amount: item.unitAmount * item.quantity,
            currency: item.currency,
          })),
      }),
    ],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Rules",
    minOrderQuantity: 3,
    maxOrderValue: 1200,
    orderValueCurrency: "USD",
    rules: [{ scope: "product", targetId: "mug", min: 2, max: 4, step: 2 }],
    published: false,
  });
  const request = new Request("https://shop.example.test/products/mug", {
    headers: { origin: "https://shop.example.test" },
  });
  expect(await loadOrderQuantityGuidance(request)).toEqual({
    min: 3,
    max: null,
    minValue: null,
    maxValue: 1200,
    currency: "USD",
  });
  const guidance = await loadQuantityGuidance(request, ["sand", "missing", "sand"]);
  expect(guidance).toEqual({ sand: { min: 2, max: 4, step: 2 } });
  await commitDocument("product_variant", "hidden", {
    product: "mug",
    sku: "HIDDEN",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: false,
  });
  const batch = await cmsCheckoutRequest(request, "tancommerceGetQuantityRules", {
    variantIds: ["sand", "hidden", "missing", "sand"],
  });
  expect(batch.status).toBe(200);
  expect(await batch.json()).toMatchObject({
    result: [{ variantId: "sand", rule: { min: 2, max: 4, step: 2 } }],
  });
  const oversized = await cmsCheckoutRequest(request, "tancommerceGetQuantityRules", {
    variantIds: Array.from({ length: 101 }, (_, index) => String(index)),
  });
  expect(oversized.ok).toBe(false);

  expect(quantityGuidanceLines(guidance.sand)).toEqual([
    "Item quantity · minimum 2, maximum 4, multiples of 2",
  ]);
  const rejected = await cmsCheckoutRequest(
    request,
    "tancommerceSetCartItem",
    { variantId: "sand", quantity: 6 },
    "POST",
  );
  expect(rejected.status).toBe(409);
  const accepted = await cmsCheckoutRequest(
    request,
    "tancommerceSetCartItem",
    { variantId: "sand", quantity: 2 },
    "POST",
  );
  expect(accepted.status).toBe(200);
  expect(() => createStorefrontCms({ dataDir, commercePlugins: [minMaxQuantityCms()] })).toThrow(
    "Min/Max requires both",
  );
  expect(() => createStorefrontCms({ dataDir, validationExtensions: [minMaxQuantity()] })).toThrow(
    "Min/Max requires both",
  );
  createStorefrontCms({ dataDir });
  expect(await loadQuantityGuidance(request, ["sand"])).toEqual({});
  expect(await loadOrderQuantityGuidance(request)).toBeNull();
}, 45_000);

it("distinguishes combined and category limits and hides empty rules", () => {
  expect(quantityGuidanceLines(null)).toEqual([]);
  expect(
    quantityGuidanceLines({
      min: 2,
      max: null,
      step: null,
      combineVariations: true,
      combinedProductRule: { min: 2, max: null, step: null },
      categoryRules: [{ categoryId: "bulk", min: null, max: 10, step: null }],
    }),
  ).toEqual(["Combined product quantity · minimum 2", "Category limit 1 · maximum 10"]);
});

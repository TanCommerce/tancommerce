import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, deleteDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { calculateCheckoutTax, createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { minMaxQuantity, minMaxQuantityCms } from "../../min-max-quantity/src/index.ts";
import { minMaxQuantityDefinition } from "../../min-max-quantity/src/definition.ts";

let dataDir: string | undefined;
// Quantity-rule tests exercise transactions and locks. Outbox delivery has separate coverage.
function uninitialized(): void {
  throw new Error("Deferred promise is not initialized.");
}
function deferred() {
  let resolve = uninitialized;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
}

async function blocked() {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 300);
  });
  return "blocked";
}
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

function op(
  name: string,
  input: Record<string, string | number | { country: string }>,
  method: "GET" | "POST",
) {
  const url = new URL(`/api/cms/v1/ops/${name}`, "https://shop.example");
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  const headers = { origin: url.origin, "content-type": "application/json" };
  const init =
    method === "POST" ? { method, headers, body: JSON.stringify(input) } : { method, headers };
  return createCmsApiHandler()(new Request(url, init));
}

it("enforces merchant rules through CMS cart and checkout operations", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "mug-rule", {
    title: "Mug rule",
    rules: [{ scope: "product", targetId: "mug", min: 2, max: 4, step: 2 }],
    published: false,
  });
  const rejected = await op("tancommerceSetCartItem", { variantId: "sand", quantity: 6 }, "POST");
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: { details: { reason: "MAX_QUANTITY", issues: [{ variantId: "sand", limit: 4 }] } },
  });
  const publicRules = await op("list", { collection: "quantity_rule" }, "GET");
  expect(await publicRules.json()).toMatchObject({ result: { items: [], total: 0 } });
  const constraint = await op("tancommerceGetQuantityRule", { variantId: "sand" }, "GET");
  expect(await constraint.json()).toEqual({ result: { min: 2, max: 4, step: 2 } });
  await commitDocument("product", "draft-parent", { title: "Draft", published: false });
  await commitDocument("product", "external-parent", {
    title: "External",
    productType: "external",
    externalUrl: "https://seller.example/item",
    published: true,
  });
  for (const [id, product, published] of [
    ["private-variant", "draft-parent", true],
    ["draft-variant", "mug", false],
    ["external-variant", "external-parent", true],
  ] as const) {
    await commitDocument("product_variant", id, {
      product,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published,
    });
    expect((await op("tancommerceGetQuantityRule", { variantId: id }, "GET")).status).toBe(404);
  }
  expect(
    (await op("tancommerceSetCartItem", { variantId: "sand", quantity: 2 }, "POST")).status,
  ).toBe(200);
  const quote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(quote.status).toBe(200);
  const version = z.object({ result: z.object({ version: z.string() }) }).parse(await quote.json())
    .result.version;
  await commitDocument("quantity_rule", "mug-rule", {
    title: "Mug rule",
    rules: [{ scope: "product", targetId: "mug", min: 2, max: 6, step: 2 }],
    published: false,
  });
  expect(
    (
      await op(
        "tancommerceConfirmCheckout",
        { quoteVersion: version, requestId: randomUUID() },
        "POST",
      )
    ).status,
  ).toBe(409);
  const fresh = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
  expect(
    (
      await op(
        "tancommerceConfirmCheckout",
        { quoteVersion: fresh, requestId: randomUUID() },
        "POST",
      )
    ).status,
  ).toBe(200);
}, 30_000);

it("enforces category bounds from server-resolved product assignments", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "category-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product_category", "beverages", {
    name: "Beverages",
    published: true,
  });
  for (const [productId, variantId] of [
    ["tea", "green-tea"],
    ["coffee", "dark-coffee"],
  ] as const) {
    await commitDocument("product", productId, {
      title: productId,
      categories: ["beverages"],
      published: true,
    });
    await commitDocument("product_variant", variantId, {
      product: productId,
      sku: variantId,
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published: true,
    });
  }
  await commitDocument("quantity_rule", "category-rule", {
    title: "Beverage quantity rule",
    rules: [{ scope: "category", targetId: "beverages", min: 3, max: 5 }],
    published: false,
  });

  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "green-tea" }, "GET")).json(),
  ).toEqual({
    result: {
      min: null,
      max: null,
      step: null,
      categoryRules: [{ categoryId: "beverages", min: 3, max: 5, step: null }],
    },
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "green-tea", quantity: 1 }, "POST")).status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "dark-coffee", quantity: 1 }, "POST")).status,
  ).toBe(200);
  const belowMinimum = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(belowMinimum.status).toBe(409);
  expect(await belowMinimum.json()).toMatchObject({
    error: {
      details: {
        reason: "MIN_QUANTITY",
        issues: [
          { scope: "category", limit: 3 },
          { scope: "category", limit: 3 },
        ],
      },
    },
  });

  expect(
    (await op("tancommerceSetCartItem", { variantId: "dark-coffee", quantity: 3 }, "POST")).status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "green-tea", quantity: 3 }, "POST")).status,
  ).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(200);
  await commitDocument("product_category", "beverages", {
    name: "Beverages",
    published: false,
  });
  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "green-tea" }, "GET")).json(),
  ).toEqual({ result: null });
  const aboveMaximum = await op(
    "tancommerceSetCartItem",
    {
      variantId: "dark-coffee",
      quantity: 6,
    },
    "POST",
  );
  expect(aboveMaximum.status).toBe(409);
  expect(await aboveMaximum.json()).toMatchObject({
    error: { details: { reason: "MAX_QUANTITY", issues: [{ scope: "category", limit: 5 }] } },
  });
  await commitDocument("quantity_rule", "category-rule", {
    title: "Invalid category rule",
    rules: [{ scope: "category", targetId: "missing-category", max: 5 }],
    published: false,
  });
  const missingCategory = await op("tancommerceGetOrderQuantityRule", {}, "GET");
  expect(missingCategory.status).toBe(500);
  expect(await missingCategory.json()).toMatchObject({
    error: { message: "A quantity rule references a missing category." },
  });
}, 30_000);

it("enforces a combined product rule across selected variants at the CMS checkout boundary", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "combined-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    published: true,
  });
  for (const [id, sku] of [
    ["red-shirt", "RED"],
    ["blue-shirt", "BLUE"],
  ] as const) {
    await commitDocument("product_variant", id, {
      product: "shirt",
      sku,
      currency: "USD",
      priceCents: 1000,
      inventory: 20,
      published: true,
    });
  }
  await commitDocument("quantity_rule", "shirt-rule", {
    title: "Combined shirt rule",
    rules: [
      {
        scope: "product",
        targetId: "shirt",
        min: 3,
        max: 5,
        combineVariations: true,
      },
      { scope: "variant", targetId: "blue-shirt", min: 1, max: 4, step: 1 },
    ],
    published: false,
  });

  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "red-shirt" }, "GET")).json(),
  ).toEqual({
    result: {
      min: 3,
      max: 5,
      step: null,
      combineVariations: true,
      combinedProductRule: { min: 3, max: 5, step: null },
    },
  });
  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "blue-shirt" }, "GET")).json(),
  ).toEqual({
    result: {
      min: 1,
      max: 4,
      step: 1,
      combineVariations: true,
      individualVariationRule: true,
      combinedProductRule: { min: 3, max: 5, step: null },
    },
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "red-shirt", quantity: 2 }, "POST")).status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "blue-shirt", quantity: 1 }, "POST")).status,
  ).toBe(200);

  expect(
    (await op("tancommerceSetCartItem", { variantId: "blue-shirt", quantity: 0 }, "POST")).status,
  ).toBe(200);
  const belowMinimum = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(belowMinimum.status).toBe(409);
  expect(await belowMinimum.json()).toMatchObject({
    error: { details: { reason: "MIN_QUANTITY", issues: [{ productId: "shirt", limit: 3 }] } },
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "blue-shirt", quantity: 1 }, "POST")).status,
  ).toBe(200);

  const excessive = await op(
    "tancommerceSetCartItem",
    { variantId: "blue-shirt", quantity: 4 },
    "POST",
  );
  expect(excessive.status).toBe(409);
  expect(await excessive.json()).toMatchObject({
    error: { details: { reason: "MAX_QUANTITY", issues: [{ productId: "shirt", limit: 5 }] } },
  });

  const quote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  const version = z.object({ result: z.object({ version: z.string() }) }).parse(await quote.json())
    .result.version;
  await commitDocument("quantity_rule", "shirt-rule", {
    title: "Order quantity rules",
    minOrderQuantity: 3,
    maxOrderQuantity: 6,
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });
  const staleCheckout = await op(
    "tancommerceConfirmCheckout",
    { quoteVersion: version, requestId: randomUUID() },
    "POST",
  );
  expect(staleCheckout.status).toBe(409);
  expect(await staleCheckout.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  await commitDocument("quantity_rule", "shirt-rule", {
    title: "Order quantity rules",
    minOrderQuantity: 3,
    maxOrderQuantity: 5,
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });
  const freshQuote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  const freshVersion = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await freshQuote.json()).result.version;
  expect(
    (
      await op(
        "tancommerceConfirmCheckout",
        { quoteVersion: freshVersion, requestId: randomUUID() },
        "POST",
      )
    ).status,
  ).toBe(200);
}, 30_000);

it("fails closed when a combined variation rule targets a non-variable product", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "invalid-combined-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [minMaxQuantityCms()],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "simple-shirt", { title: "Simple shirt", published: true });
  await commitDocument("product_variant", "simple-shirt-variant", {
    product: "simple-shirt",
    sku: "SIMPLE",
    currency: "USD",
    priceCents: 1000,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "simple-shirt-rule", {
    title: "Invalid combined rule",
    rules: [
      {
        scope: "product",
        targetId: "simple-shirt",
        min: 2,
        combineVariations: true,
      },
    ],
    published: false,
  });

  const response = await op(
    "tancommerceGetQuantityRule",
    { variantId: "simple-shirt-variant" },
    "GET",
  );
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({
    error: { message: "Combine variations quantity rules require a variable product." },
  });

  await commitDocument("quantity_rule", "simple-shirt-rule", {
    title: "Invalid variant-scoped combined rule",
    rules: [
      {
        scope: "variant",
        targetId: "simple-shirt-variant",
        min: 2,
        combineVariations: true,
      },
    ],
    published: false,
  });
  const variantRule = await op(
    "tancommerceGetQuantityRule",
    { variantId: "simple-shirt-variant" },
    "GET",
  );
  expect(variantRule.status).toBe(500);
  expect(await variantRule.json()).toMatchObject({
    error: { message: "A quantity rule is invalid." },
  });
}, 30_000);

it("enforces order quantity limits and private product exclusions through checkout operations", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "order-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    published: true,
  });
  await commitDocument("product", "gift-wrap", { title: "Gift wrap", published: true });
  for (const [id, product, sku] of [
    ["red-shirt", "shirt", "RED"],
    ["blue-shirt", "shirt", "BLUE"],
    ["gift-wrap-variant", "gift-wrap", "WRAP"],
  ] as const) {
    await commitDocument("product_variant", id, {
      product,
      sku,
      currency: "USD",
      priceCents: 1000,
      inventory: 20,
      published: true,
    });
  }
  await commitDocument("quantity_rule", "order-rule", {
    title: "Order quantity rules",
    minOrderQuantity: 3,
    maxOrderQuantity: 5,
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });

  expect(await (await op("tancommerceGetOrderQuantityRule", {}, "GET")).json()).toEqual({
    result: { min: 3, max: 5 },
  });
  expect(
    await (
      await op("tancommerceGetQuantityRule", { variantId: "gift-wrap-variant" }, "GET")
    ).json(),
  ).toEqual({
    result: null,
  });
  expect(await (await op("list", { collection: "quantity_rule" }, "GET")).json()).toMatchObject({
    result: { items: [], total: 0 },
  });

  expect(
    (await op("tancommerceSetCartItem", { variantId: "red-shirt", quantity: 2 }, "POST")).status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "gift-wrap-variant", quantity: 4 }, "POST"))
      .status,
  ).toBe(200);
  const belowMinimum = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(belowMinimum.status).toBe(409);
  expect(await belowMinimum.json()).toMatchObject({
    error: {
      details: { reason: "MIN_QUANTITY", issues: [{ scope: "order", limit: 3 }] },
    },
  });

  expect(
    (await op("tancommerceSetCartItem", { variantId: "blue-shirt", quantity: 1 }, "POST")).status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "red-shirt", quantity: 6 }, "POST")).status,
  ).toBe(409);
  const quote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  const version = z.object({ result: z.object({ version: z.string() }) }).parse(await quote.json())
    .result.version;
  expect(
    (
      await op(
        "tancommerceConfirmCheckout",
        { quoteVersion: version, requestId: randomUUID() },
        "POST",
      )
    ).status,
  ).toBe(200);
}, 30_000);

it("enforces order merchandise-value limits with server prices, currency, and product exclusions", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "order-value-rules-"));
  let taxRateBps = 1000;
  let resolution: "valid" | "missing" | "duplicate" = "valid";
  let checkoutCountry: string | undefined;
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [
            minMaxQuantity({
              resolveOrderValue: async ({ items, stage, checkoutDestination }) => {
                if (stage === "checkout") {
                  checkoutCountry = checkoutDestination?.country;
                }
                if (resolution === "missing") {
                  return null;
                }
                const tax = calculateCheckoutTax({
                  items: items.map((item) => ({
                    variantId: item.variantId,
                    lineSubtotal: item.unitAmount * item.quantity,
                    taxClass: "",
                    taxStatus: "taxable",
                  })),
                  taxClassSlugs: [],
                  rates: [{ id: "us", country: "US", priority: 1, rateBps: taxRateBps }],
                  destination: { country: checkoutDestination?.country ?? "US" },
                  priceBasis: "exclusive",
                  shipping: { amount: 0, taxClass: { mode: "none" } },
                });
                return tax.lines.map((line, index) => ({
                  variantId: resolution === "duplicate" ? items[0].variantId : line.variantId,
                  currency: items[index].currency,
                  amount: line.grossAmount,
                }));
              },
            }),
          ],
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  for (const [id, priceCents] of [
    ["shirt", 1000],
    ["gift-wrap", 10_000],
  ] as const) {
    await commitDocument("product", id, { title: id, published: true });
    await commitDocument("product_variant", `${id}-variant`, {
      product: id,
      sku: id.toUpperCase(),
      currency: "USD",
      priceCents,
      inventory: 20,
      published: true,
    });
  }
  await commitDocument("quantity_rule", "order-rule", {
    title: "Order merchandise value rules",
    minOrderValue: 1650,
    maxOrderValue: 2200,
    orderValueCurrency: "USD",
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });

  expect(await (await op("tancommerceGetOrderQuantityRule", {}, "GET")).json()).toEqual({
    result: { min: null, max: null, minValue: 1650, maxValue: 2200, currency: "USD" },
  });
  const forgedPrice = await op(
    "tancommerceSetCartItem",
    { variantId: "shirt-variant", quantity: 1, unitAmount: 1, currency: "EUR" },
    "POST",
  );
  expect(forgedPrice.status).toBe(400);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "shirt-variant", quantity: 1 }, "POST"))
      .status,
  ).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "gift-wrap-variant", quantity: 1 }, "POST"))
      .status,
  ).toBe(200);
  const belowMinimum = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(belowMinimum.status).toBe(409);
  expect(await belowMinimum.json()).toMatchObject({
    error: {
      details: {
        reason: "MIN_ORDER_VALUE",
        issues: [{ code: "MIN_ORDER_VALUE", limit: 1650, currency: "USD" }],
      },
    },
  });

  expect(
    (await op("tancommerceSetCartItem", { variantId: "shirt-variant", quantity: 2 }, "POST"))
      .status,
  ).toBe(200);
  const atValueBoundary = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(atValueBoundary.status).toBe(200);
  const reviewedVersion = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await atValueBoundary.json()).result.version;
  expect(
    (await op("tancommerceSetCheckoutDestination", { destination: { country: "US" } }, "POST"))
      .status,
  ).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(200);
  expect(checkoutCountry).toBe("US");
  taxRateBps = 900;
  const changedTaxQuote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  const changedTaxVersion = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await changedTaxQuote.json()).result.version;
  expect(changedTaxVersion).not.toBe(reviewedVersion);
  taxRateBps = 1000;
  for (const invalid of ["missing", "duplicate"] as const) {
    resolution = invalid;
    const unavailable = await op("tancommerceGetCheckoutQuote", {}, "GET");
    expect(unavailable.status).toBe(409);
    expect(await unavailable.json()).toMatchObject({
      error: { details: { reason: "ORDER_VALUE_UNAVAILABLE" } },
    });
  }
  resolution = "valid";

  await commitDocument("quantity_rule", "order-rule", {
    title: "Changed order merchandise value rules",
    minOrderValue: 1650,
    maxOrderValue: 2750,
    orderValueCurrency: "USD",
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });
  const updatedValueQuote = await op("tancommerceGetCheckoutQuote", {}, "GET");
  const updatedVersion = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await updatedValueQuote.json()).result.version;
  expect(updatedValueQuote.status).toBe(200);
  expect(updatedVersion).not.toBe(reviewedVersion);
  await commitDocument("quantity_rule", "order-rule", {
    title: "Order merchandise value rules",
    minOrderValue: 1650,
    maxOrderValue: 2200,
    orderValueCurrency: "USD",
    rules: [
      {
        scope: "product",
        targetId: "gift-wrap",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });
  const aboveMaximum = await op(
    "tancommerceSetCartItem",
    { variantId: "shirt-variant", quantity: 3 },
    "POST",
  );
  expect(aboveMaximum.status).toBe(409);
  expect(await aboveMaximum.json()).toMatchObject({
    error: {
      details: {
        reason: "MAX_ORDER_VALUE",
        issues: [{ code: "MAX_ORDER_VALUE", limit: 2200, currency: "USD" }],
      },
    },
  });

  await commitDocument("quantity_rule", "order-rule", {
    title: "Mismatched order merchandise value currency",
    minOrderValue: 1650,
    orderValueCurrency: "EUR",
    rules: [],
    published: false,
  });
  const unsupportedCurrency = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(unsupportedCurrency.status).toBe(409);
  expect(await unsupportedCurrency.json()).toMatchObject({
    error: {
      details: {
        reason: "ORDER_VALUE_UNAVAILABLE",
        issues: [{ code: "ORDER_VALUE_UNAVAILABLE", currency: "EUR" }],
      },
    },
  });
  await commitDocument("quantity_rule", "order-rule", {
    title: "Missing order value currency",
    minOrderValue: 1650,
    orderValueCurrency: "",
    rules: [],
    published: false,
  });
  const missingCurrency = await op("tancommerceGetOrderQuantityRule", {}, "GET");
  expect(missingCurrency.status).toBe(500);
  expect(await missingCurrency.json()).toMatchObject({
    error: { message: "Order value rules are invalid." },
  });
  await commitDocument("quantity_rule", "order-rule", {
    title: "Reversed order value bounds",
    minOrderValue: 2000,
    maxOrderValue: 1000,
    orderValueCurrency: "USD",
    rules: [],
    published: false,
  });
  const reversedBounds = await op("tancommerceGetOrderQuantityRule", {}, "GET");
  expect(reversedBounds.status).toBe(500);
  expect(await reversedBounds.json()).toMatchObject({
    error: { message: "Order value rules are invalid." },
  });
}, 30_000);

it("fails closed for invalid order limits and category order exclusions", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "invalid-order-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [minMaxQuantityCms()],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "shirt", { title: "Shirt", published: true });
  await commitDocument("product_variant", "shirt-variant", {
    product: "shirt",
    sku: "SHIRT",
    currency: "USD",
    priceCents: 1000,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Invalid order limits",
    minOrderQuantity: 5,
    maxOrderQuantity: 2,
    rules: [],
    published: false,
  });

  const invalidOrderLimits = await op("tancommerceGetOrderQuantityRule", {}, "GET");
  expect(invalidOrderLimits.status).toBe(500);
  expect(await invalidOrderLimits.json()).toMatchObject({
    error: { message: "Order quantity rules are invalid." },
  });

  await commitDocument("quantity_rule", "rules", {
    title: "Invalid category exclusion",
    minOrderQuantity: 0,
    maxOrderQuantity: 0,
    rules: [
      {
        scope: "category",
        targetId: "category",
        excludeFromOrderRules: true,
      },
    ],
    published: false,
  });
  const invalidCategoryExclusion = await op("tancommerceGetOrderQuantityRule", {}, "GET");
  expect(invalidCategoryExclusion.status).toBe(500);
  expect(await invalidCategoryExclusion.json()).toMatchObject({
    error: { message: "A quantity rule is invalid." },
  });
}, 30_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL).each(["update", "delete"] as const)(
  "serializes rule %s with checkout confirmation",
  async (action) => {
    const connectionString = z.string().min(1).parse(process.env.TANCOMMERCE_TEST_POSTGRES_URL);
    const definition = createTancommerceDefinition({ cart: true });
    const base = minMaxQuantity();
    let pause = false;
    const entered = deferred();
    const resume = deferred();
    const extension = {
      ...base,
      async validate(input: Parameters<typeof base.validate>[0]) {
        const result = await base.validate(input);
        if (pause && input.stage === "checkout") {
          entered.resolve();
          await resume.promise;
        }
        return result;
      },
    };
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
      {
        blockTypes: [],
        events: { dispatch: "manual" },
        plugins: [
          tancommerce({
            definition,
            resolveCartOwner: () => "shopper",
            validationExtensions: [extension],
          }),
          minMaxQuantityCms(),
        ],
        storage: createPostgresStorage({
          connectionString,
          prefix: `q_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        }),
        auth: { getUser: () => null },
      },
    );
    await commitDocument("product", "mug", { title: "Mug", published: true });
    await commitDocument("product_variant", "sand", {
      product: "mug",
      sku: "SAND",
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published: true,
    });
    await commitDocument("quantity_rule", "mug-rule", {
      title: "Mug rule",
      rules: [{ scope: "product", targetId: "mug", min: 1, max: 4, step: 1 }],
      published: false,
    });
    expect(
      (await op("tancommerceSetCartItem", { variantId: "sand", quantity: 2 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
    pause = true;
    const confirming = op(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote, requestId: randomUUID() },
      "POST",
    );
    await entered.promise;
    const edit =
      action === "delete"
        ? deleteDocument("quantity_rule", "mug-rule")
        : commitDocument("quantity_rule", "mug-rule", {
            title: "Mug rule",
            rules: [{ scope: "product", targetId: "mug", min: 1, max: 1, step: 1 }],
            published: false,
          });
    try {
      const result = await Promise.race([edit.then(() => "edited"), blocked()]);
      expect(result).toBe("blocked");
    } finally {
      resume.resolve();
    }
    expect((await confirming).status).toBe(200);
    await edit;
    expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(
      action === "delete" ? 200 : 409,
    );
  },
  30_000,
);

it
  .skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)
  .each(["product membership", "unused category target"] as const)(
  "serializes category %s changes with checkout confirmation",
  async (change) => {
    const connectionString = z.string().min(1).parse(process.env.TANCOMMERCE_TEST_POSTGRES_URL);
    const definition = createTancommerceDefinition({ cart: true });
    const base = minMaxQuantity();
    let pause = false;
    const entered = deferred();
    const resume = deferred();
    const extension = {
      ...base,
      async validate(input: Parameters<typeof base.validate>[0]) {
        const result = await base.validate(input);
        if (pause && input.stage === "checkout") {
          entered.resolve();
          await resume.promise;
        }
        return result;
      },
    };
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
      {
        blockTypes: [],
        events: { dispatch: "manual" },
        plugins: [
          tancommerce({
            definition,
            resolveCartOwner: () => "shopper",
            validationExtensions: [extension],
          }),
          minMaxQuantityCms(),
        ],
        storage: createPostgresStorage({
          connectionString,
          prefix: `q_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        }),
        auth: { getUser: () => null },
      },
    );
    await commitDocument("product_category", "beverages", {
      name: "Beverages",
      published: true,
    });
    await commitDocument("product_category", "unused-category", {
      name: "Unused category",
      published: true,
    });
    await commitDocument("product", "tea", {
      title: "Tea",
      categories: ["beverages"],
      published: true,
    });
    await commitDocument("product_variant", "green-tea", {
      product: "tea",
      sku: "GREEN-TEA",
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published: true,
    });
    await commitDocument("quantity_rule", "category-rule", {
      title: "Beverage rule",
      rules: [
        { scope: "category", targetId: "beverages", min: 1, max: 4 },
        { scope: "category", targetId: "unused-category", min: 1, max: 4 },
      ],
      published: false,
    });
    expect(
      (await op("tancommerceSetCartItem", { variantId: "green-tea", quantity: 2 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
    pause = true;
    const confirming = op(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote, requestId: randomUUID() },
      "POST",
    );
    await entered.promise;
    const edit =
      change === "product membership"
        ? commitDocument("product", "tea", {
            title: "Tea",
            categories: [],
            published: true,
          })
        : deleteDocument("product_category", "unused-category");
    try {
      expect(await Promise.race([edit.then(() => "edited"), blocked()])).toBe("blocked");
    } finally {
      resume.resolve();
    }
    expect((await confirming).status).toBe(200);
    await edit;
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes the first rule set creation with checkout confirmation",
  async () => {
    const connectionString = z.string().min(1).parse(process.env.TANCOMMERCE_TEST_POSTGRES_URL);
    const definition = createTancommerceDefinition({ cart: true });
    const base = minMaxQuantity();
    let pause = false;
    const entered = deferred();
    const resume = deferred();
    const extension = {
      ...base,
      async validate(input: Parameters<typeof base.validate>[0]) {
        const result = await base.validate(input);
        if (pause && input.stage === "checkout") {
          entered.resolve();
          await resume.promise;
        }
        return result;
      },
    };
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
      {
        blockTypes: [],
        events: { dispatch: "manual" },
        plugins: [
          tancommerce({
            definition,
            resolveCartOwner: () => "shopper",
            validationExtensions: [extension],
          }),
          minMaxQuantityCms(),
        ],
        storage: createPostgresStorage({
          connectionString,
          prefix: `q_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        }),
        auth: { getUser: () => null },
      },
    );
    await commitDocument("product", "mug", { title: "Mug", published: true });
    await commitDocument("product_variant", "sand", {
      product: "mug",
      sku: "SAND",
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published: true,
    });
    expect(
      (await op("tancommerceSetCartItem", { variantId: "sand", quantity: 2 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
    pause = true;
    const confirming = op(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote, requestId: randomUUID() },
      "POST",
    );
    await entered.promise;
    const edit = commitDocument("quantity_rule", "rules", {
      title: "Rules",
      rules: [{ scope: "product", targetId: "mug", min: 0, max: 1, step: 0 }],
      published: false,
    });
    try {
      const result = await Promise.race([edit.then(() => "edited"), blocked()]);
      expect(result).toBe("blocked");
    } finally {
      resume.resolve();
    }
    expect((await confirming).status).toBe(200);
    await edit;
    expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(409);
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "requires a fresh review when an in-flight rule edit commits first",
  async () => {
    const connectionString = z.string().min(1).parse(process.env.TANCOMMERCE_TEST_POSTGRES_URL);
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
      {
        blockTypes: [],
        events: { dispatch: "manual" },
        plugins: [
          tancommerce({
            definition,
            resolveCartOwner: () => "shopper",
            validationExtensions: [minMaxQuantity()],
          }),
          minMaxQuantityCms(),
        ],
        storage: createPostgresStorage({
          connectionString,
          prefix: `q_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        }),
        auth: { getUser: () => null },
      },
    );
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
      rules: [{ scope: "product", targetId: "mug", min: 0, max: 4, step: 0 }],
      published: false,
    });
    expect(
      (await op("tancommerceSetCartItem", { variantId: "sand", quantity: 2 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
    const entered = deferred();
    const resume = deferred();
    const editing = (await getStorage()).transaction(async () => {
      await commitDocument("quantity_rule", "rules", {
        title: "Rules",
        rules: [{ scope: "product", targetId: "mug", min: 0, max: 1, step: 0 }],
        published: false,
      });
      entered.resolve();
      await resume.promise;
    });
    await entered.promise;
    const confirming = op(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote, requestId: randomUUID() },
      "POST",
    );
    try {
      expect(await Promise.race([confirming.then(() => "confirmed"), blocked()])).toBe("blocked");
    } finally {
      resume.resolve();
    }
    await editing;
    expect((await confirming).status).toBe(409);
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "rejects confirmation if the first rule set appears while locks are being acquired",
  async () => {
    const connectionString = z.string().min(1).parse(process.env.TANCOMMERCE_TEST_POSTGRES_URL);
    const definition = createTancommerceDefinition({ cart: true });
    const base = minMaxQuantity();
    const entered = deferred();
    const resume = deferred();
    const extension = {
      ...base,
      async lockForCheckout(tx: Parameters<NonNullable<typeof base.lockForCheckout>>[0]) {
        const lock = base.lockForCheckout;
        if (!lock) {
          throw new Error("Expected checkout lock");
        }
        let first = true;
        await lock({
          ...tx,
          async queryDocuments(query) {
            const result = await tx.queryDocuments(query);
            if (first) {
              first = false;
              entered.resolve();
              await resume.promise;
            }
            return result;
          },
        });
      },
    };
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
      {
        blockTypes: [],
        events: { dispatch: "manual" },
        plugins: [
          tancommerce({
            definition,
            resolveCartOwner: () => "shopper",
            validationExtensions: [extension],
          }),
          minMaxQuantityCms(),
        ],
        storage: createPostgresStorage({
          connectionString,
          prefix: `q_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        }),
        auth: { getUser: () => null },
      },
    );
    await commitDocument("product", "mug", { title: "Mug", published: true });
    await commitDocument("product_variant", "sand", {
      product: "mug",
      sku: "SAND",
      currency: "USD",
      priceCents: 100,
      inventory: 20,
      published: true,
    });
    expect(
      (await op("tancommerceSetCartItem", { variantId: "sand", quantity: 2 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await op("tancommerceGetCheckoutQuote", {}, "GET")).json()).result.version;
    const confirming = op(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote, requestId: randomUUID() },
      "POST",
    );
    await entered.promise;
    try {
      await commitDocument("quantity_rule", "rules", {
        title: "Rules",
        rules: [{ scope: "product", targetId: "mug", min: 0, max: 1, step: 0 }],
        published: false,
      });
    } finally {
      resume.resolve();
    }
    expect((await confirming).status).toBe(409);
  },
  30_000,
);

it("enforces variation order and category-multiple exclusions through the CMS", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "quantity-variation-exclusions-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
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
        }),
        minMaxQuantityCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product_category", "extras", { name: "Extras", published: true });
  await commitDocument("product", "box", {
    title: "Box",
    productType: "variable",
    categories: ["extras"],
    published: true,
  });
  for (const variant of ["gift", "regular"]) {
    await commitDocument("product_variant", variant, {
      product: "box",
      sku: variant,
      currency: "USD",
      priceCents: 500,
      inventory: 20,
      published: true,
    });
  }
  await commitDocument("quantity_rule", "rules", {
    title: "Rules",
    minOrderQuantity: 3,
    minOrderValue: 1500,
    orderValueCurrency: "USD",
    rules: [
      { scope: "category", targetId: "extras", step: 3 },
      {
        scope: "variant",
        targetId: "gift",
        max: 2,
        excludeFromOrderRules: true,
        excludeFromCategoryGroupRules: true,
      },
    ],
    published: false,
  });
  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "gift" }, "GET")).json(),
  ).toEqual({
    result: {
      min: null,
      max: 2,
      step: null,
      categoryRules: [{ categoryId: "extras", min: null, max: null, step: null }],
    },
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "gift", quantity: 2 }, "POST")).status,
  ).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(200);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "gift", quantity: 3 }, "POST")).status,
  ).toBe(409);
  expect(
    (await op("tancommerceSetCartItem", { variantId: "regular", quantity: 3 }, "POST")).status,
  ).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(200);

  await commitDocument("quantity_rule", "rules", {
    title: "Inherited rules",
    rules: [
      { scope: "product", targetId: "box", min: 4, max: 10, step: 2 },
      { scope: "variant", targetId: "gift", max: 8 },
    ],
    published: false,
  });
  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "gift" }, "GET")).json(),
  ).toEqual({ result: { min: 4, max: 8, step: 2 } });
  const inherited = await op("tancommerceGetCheckoutQuote", {}, "GET");
  expect(inherited.status).toBe(409);
  expect(await inherited.json()).toMatchObject({
    error: {
      details: {
        reason: "MIN_QUANTITY",
        issues: [
          { variantId: "gift", limit: 4 },
          { variantId: "regular", limit: 4 },
        ],
      },
    },
  });
  await commitDocument("product_category", "featured", { name: "Featured", published: true });
  await commitDocument("product", "box", {
    title: "Box",
    productType: "variable",
    categories: ["extras", "featured"],
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Category inheritance",
    rules: [
      { scope: "category", targetId: "extras", min: 4, max: 8, step: 2 },
      { scope: "category", targetId: "featured", min: 3, max: 5, step: 3 },
    ],
    published: false,
  });
  expect(
    await (await op("tancommerceGetQuantityRule", { variantId: "gift" }, "GET")).json(),
  ).toEqual({
    result: {
      min: null,
      max: null,
      step: null,
      categoryRules: [
        { categoryId: "extras", min: null, max: 8, step: 2 },
        { categoryId: "featured", min: 3, max: null, step: null },
      ],
    },
  });
});

it("projects only effective public category limits and identifies combined product bounds", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "quantity-guidance-precedence-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      auth: { getUser: () => null },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => "shopper",
          validationExtensions: [minMaxQuantity()],
        }),
        minMaxQuantityCms(),
      ],
    },
  );
  await commitDocument("product_category", "public", { name: "Public", published: true });
  await commitDocument("product_category", "private", { name: "Private", published: false });
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    categories: ["public", "private"],
    published: true,
  });
  await commitDocument("product_variant", "red", {
    product: "shirt",
    sku: "RED",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "rules", {
    title: "Rules",
    published: false,
    rules: [
      { scope: "product", targetId: "shirt", combineVariations: true },
      { scope: "category", targetId: "public", min: 4, max: 5, step: 4 },
      { scope: "category", targetId: "private", min: 2, max: 9, step: 2 },
    ],
  });
  const response = await (
    await op("tancommerceGetQuantityRule", { variantId: "red" }, "GET")
  ).json();
  expect(response).toMatchObject({
    result: {
      categoryRules: [{ categoryId: "public", min: null, max: null, step: null }],
    },
  });
  expect(JSON.stringify(response)).not.toContain("private");
  await commitDocument("product_category", "private", { name: "Private", published: true });
  const updated = await (
    await op("tancommerceGetQuantityRule", { variantId: "red" }, "GET")
  ).json();
  expect(updated).toMatchObject({
    result: {
      categoryBoundsCombined: true,
      categoryRules: [
        { categoryId: "private", min: 2, max: 9, step: 2 },
        { categoryId: "public", min: null, max: null, step: null },
      ],
    },
  });
  expect(
    (await op("tancommerceSetCartItem", { variantId: "red", quantity: 2 }, "POST")).status,
  ).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(200);
}, 30_000);

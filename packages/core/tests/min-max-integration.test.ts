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
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { minMaxQuantity, minMaxQuantityCms } from "../../min-max-quantity/src/index.ts";
import { minMaxQuantityDefinition } from "../../min-max-quantity/src/definition.ts";

let dataDir: string | undefined;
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

function op(name: string, input: Record<string, string | number>, method: "GET" | "POST") {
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

it("enforces a combined product rule across selected variants at the CMS checkout boundary", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "combined-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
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

it("fails closed when a combined variation rule targets a non-variable product", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "invalid-combined-quantity-rules-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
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

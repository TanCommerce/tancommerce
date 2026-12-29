import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, listAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { minMaxQuantity, minMaxQuantityCms } from "@tancommerce/min-max-quantity";
import { minMaxQuantityDefinition } from "@tancommerce/min-max-quantity/definition";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

let dataDirectory;

function operation(name, input = {}, method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, "https://shop.example");
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  const headers = { origin: url.origin, "content-type": "application/json" };
  const init =
    method === "POST" ? { method, headers, body: JSON.stringify(input) } : { method, headers };
  return createCmsApiHandler()(new Request(url, init));
}

try {
  const [tancommercePackage, extensionPackage, cmsPackage] = await Promise.all([
    readFile(
      new URL("./node_modules/tancommerce/package.json", `file://${process.cwd()}/`),
      "utf8",
    ),
    readFile(
      new URL(
        "./node_modules/@tancommerce/min-max-quantity/package.json",
        `file://${process.cwd()}/`,
      ),
      "utf8",
    ),
    readFile(
      new URL("./node_modules/@tanstack/cms-core/package.json", `file://${process.cwd()}/`),
      "utf8",
    ),
  ]);
  const versions = {
    tancommerce: JSON.parse(tancommercePackage).version,
    minMax: JSON.parse(extensionPackage).version,
    cmsCore: JSON.parse(cmsPackage).version,
  };
  const candidate = Boolean(process.env.TANCOMMERCE_EXPECTED_PACKAGE_VERSIONS);
  const expected = candidate
    ? JSON.parse(process.env.TANCOMMERCE_EXPECTED_PACKAGE_VERSIONS)
    : { tancommerce: "0.1.0", minMax: "0.1.0", cmsCore: "0.1.0" };
  assert.deepEqual(versions, expected);

  dataDirectory = await mkdtemp(join(tmpdir(), "tancommerce-published-minmax-host-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [definition, minMaxQuantityDefinition] }),
    {
      blockTypes: [],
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
      dataDir: dataDirectory,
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
  await commitDocument("product", "gift-wrap", { title: "Gift wrap", published: true });
  await commitDocument("product_variant", "gift-wrap-variant", {
    product: "gift-wrap",
    sku: "GIFT",
    currency: "USD",
    priceCents: 10_000,
    inventory: 20,
    published: true,
  });
  await commitDocument("quantity_rule", "order-rule", {
    title: "Order merchandise value rules",
    minOrderValue: 1500,
    maxOrderValue: 2000,
    orderValueCurrency: "USD",
    rules: [{ scope: "product", targetId: "gift-wrap", excludeFromOrderRules: true }],
    published: false,
  });

  const privateRules = await listAs(publicContext(), { collection: "quantity_rule" });
  assert.equal(privateRules.items.length, 0, "anonymous shoppers cannot list private rule records");
  if (candidate) {
    const batch = await operation("tancommerceGetQuantityRules", {
      variantIds: ["shirt-variant", "missing", "shirt-variant"],
    });
    assert.equal(batch.status, 200);
    assert.deepEqual(await batch.json(), { result: [] });
    await commitDocument("quantity_rule", "order-rule", {
      title: "Public product guidance",
      minOrderValue: 1500,
      maxOrderValue: 2000,
      orderValueCurrency: "USD",
      rules: [
        { scope: "product", targetId: "shirt", min: 2, max: 4 },
        { scope: "product", targetId: "gift-wrap", excludeFromOrderRules: true },
      ],
      published: false,
    });
    const publicBatch = await operation("tancommerceGetQuantityRules", {
      variantIds: ["shirt-variant", "missing", "shirt-variant"],
    });
    assert.deepEqual(await publicBatch.json(), {
      result: [{ variantId: "shirt-variant", rule: { min: 2, max: 4, step: null } }],
    });
    await commitDocument("quantity_rule", "order-rule", {
      title: "Order merchandise value rules",
      minOrderValue: 1500,
      maxOrderValue: 2000,
      orderValueCurrency: "USD",
      rules: [{ scope: "product", targetId: "gift-wrap", excludeFromOrderRules: true }],
      published: false,
    });
  }
  const constraints = await (await operation("tancommerceGetOrderQuantityRule")).json();
  assert.deepEqual(constraints, {
    result: { min: null, max: null, minValue: 1500, maxValue: 2000, currency: "USD" },
  });

  const below = await operation(
    "tancommerceSetCartItem",
    { variantId: "shirt-variant", quantity: 1 },
    "POST",
  );
  assert.equal(below.status, 200);
  const lowQuote = await operation("tancommerceGetCheckoutQuote");
  assert.equal(lowQuote.status, 409);
  assert.equal((await lowQuote.json()).error.details.reason, "MIN_ORDER_VALUE");

  const forged = await operation(
    "tancommerceSetCartItem",
    { variantId: "shirt-variant", quantity: 2, unitAmount: 1, currency: "EUR" },
    "POST",
  );
  assert.ok([200, 400].includes(forged.status), "forged price fields are ignored or rejected");
  if (forged.status === 400) {
    const accepted = await operation(
      "tancommerceSetCartItem",
      { variantId: "shirt-variant", quantity: 2 },
      "POST",
    );
    assert.equal(accepted.status, 200);
  }
  const gift = await operation(
    "tancommerceSetCartItem",
    { variantId: "gift-wrap-variant", quantity: 1 },
    "POST",
  );
  assert.equal(gift.status, 200, "excluded $100 gift wrap does not count toward the $20 maximum");
  const atBoundary = await operation("tancommerceGetCheckoutQuote");
  assert.equal(atBoundary.status, 200, "two server-priced $10 shirts pass the $20 maximum");
  const firstVersion = (await atBoundary.json()).result.version;

  await commitDocument("quantity_rule", "order-rule", {
    title: "Changed order merchandise value rules",
    minOrderValue: 1500,
    maxOrderValue: 2500,
    orderValueCurrency: "USD",
    rules: [{ scope: "product", targetId: "gift-wrap", excludeFromOrderRules: true }],
    published: false,
  });
  const staleConfirmation = await operation(
    "tancommerceConfirmCheckout",
    { quoteVersion: firstVersion, requestId: randomUUID() },
    "POST",
  );
  assert.equal(staleConfirmation.status, 409);
  assert.equal((await staleConfirmation.json()).error.details.reason, "QUOTE_CHANGED");
  const changed = await operation("tancommerceGetCheckoutQuote");
  assert.equal(changed.status, 200);
  const secondVersion = (await changed.json()).result.version;
  assert.notEqual(
    secondVersion,
    firstVersion,
    "changed limits change the checkout validation version",
  );

  await commitDocument("quantity_rule", "order-rule", {
    title: "Order merchandise value rules",
    minOrderValue: 1500,
    maxOrderValue: 2000,
    orderValueCurrency: "USD",
    rules: [{ scope: "product", targetId: "gift-wrap", excludeFromOrderRules: true }],
    published: false,
  });
  const above = await operation(
    "tancommerceSetCartItem",
    { variantId: "shirt-variant", quantity: 3 },
    "POST",
  );
  assert.equal(above.status, 409);
  assert.equal((await above.json()).error.details.reason, "MAX_ORDER_VALUE");

  await commitDocument("quantity_rule", "order-rule", {
    title: "Currency mismatch",
    minOrderValue: 1500,
    orderValueCurrency: "EUR",
    rules: [],
    published: false,
  });
  const mismatch = await operation("tancommerceGetCheckoutQuote");
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).error.details.reason, "ORDER_VALUE_UNAVAILABLE");

  await commitDocument("quantity_rule", "order-rule", {
    title: "Reversed value bounds",
    minOrderValue: 2000,
    maxOrderValue: 1000,
    orderValueCurrency: "USD",
    rules: [],
    published: false,
  });
  const invalid = await operation("tancommerceGetOrderQuantityRule");
  assert.equal(invalid.status, 500, "invalid configuration fails closed");
  assert.match((await invalid.json()).error.message, /invalid/i);

  process.stdout.write(
    `${JSON.stringify(
      {
        packages: versions,
        cmsRevision: "41e86d5baadbfb75f15354a5ce45a790b9bb54e6",
        artifactSource: candidate ? "locally packed candidate" : "npm registry",
        ...(candidate
          ? { artifactSha256: JSON.parse(process.env.TANCOMMERCE_CANDIDATE_SHA256) }
          : null),
        passed: [
          ...(candidate ? ["batched public variant guidance and deduplication"] : []),
          "anonymous rule isolation",
          "public limits operation",
          "minimum-value failure",
          "forged client price ignored or rejected",
          "excluded product handling",
          "exact upper boundary",
          "rule-version invalidation",
          "stale checkout confirmation rejected",
          "maximum-value failure",
          "currency mismatch",
          "invalid rules fail closed",
        ],
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await closeStore();
  if (dataDirectory) {
    await rm(dataDirectory, { recursive: true, force: true });
  }
}

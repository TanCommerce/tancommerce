import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://wildcard-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-wildcard-host-"));
function operation(name, input, method = "POST") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: { origin, cookie: "shopper=buyer", "content-type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}
try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    auth: { getUser: () => null },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => "guest:buyer",
        stripeCheckout: {
          successUrl: `${origin}/result`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({ shipping: 0, discount: 0, tax: 0 }),
        },
      }),
    ],
  });
  for (const id of ["color", "size"]) {
    await commitDocument("product_attribute", id, { name: id, published: true });
  }
  for (const [id, attribute] of [
    ["red", "color"],
    ["blue", "color"],
    ["large", "size"],
  ]) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published: true });
  }
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["red", "blue", "large"],
    published: true,
  });
  await commitDocument("product_variant", "any-color", {
    product: "shirt",
    sku: "ANY",
    variationAttributeTerms: ["large"],
    variationAnyAttributes: ["color"],
    variationMenuOrder: 1,
    published: true,
    isActive: true,
    currency: "USD",
    priceCents: 0,
    inventory: 2,
    virtual: true,
  });
  const input = { variantId: "any-color", quantity: 1, attributeTermIds: ["blue", "large"] };
  assert.equal((await operation("tancommerceSetCartItem", input)).status, 200);
  const conflict = await operation("tancommerceSetCartItem", {
    ...input,
    attributeTermIds: ["red", "large"],
  });
  assert.equal(conflict.status, 409);
  const quote = await operation("tancommerceGetCheckoutQuote", {}, "GET");
  assert.equal(quote.status, 200);
  const priced = (await quote.json()).result;
  assert.deepEqual(priced.items[0].attributeTermIds, ["blue", "large"]);
  const checkout = await operation("tancommerceConfirmCheckout", {
    quoteVersion: priced.version,
    requestId: randomUUID(),
  });
  assert.equal(checkout.status, 200);
  const orderId = (await checkout.json()).result.id;
  const order = await getAs(systemContext("Verify local checkout snapshot"), {
    collection: "order",
    id: orderId,
    populate: false,
  });
  assert.deepEqual(order?.doc.items[0].attributeTermIds, ["blue", "large"]);
  process.stdout.write("Built TanCommerce wildcard CMS host checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

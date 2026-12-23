import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://published-identity.example.test";
let dataDirectory;

function shopperOwner(request) {
  const session = request.headers.get("cookie")?.match(/(?:^|;\s*)shopper=([^;]+)/)?.[1];
  if (session === "alice-primary" || session === "alice-returning") {
    return "account:alice";
  }
  if (session === "bob") {
    return "account:bob";
  }
  return session ? `guest:${session}` : null;
}

function operation(name, input, cookie, method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  const headers = new Headers({ origin, ...(cookie ? { cookie } : null) });
  if (method === "POST") {
    headers.set("content-type", "application/json");
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}

try {
  const packageJson = JSON.parse(
    await readFile(
      new URL("./node_modules/tancommerce/package.json", `file://${process.cwd()}/`),
      "utf8",
    ),
  );
  assert.equal(packageJson.version, "0.1.1");

  dataDirectory = await mkdtemp(join(tmpdir(), "tancommerce-published-identity-host-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: shopperOwner,
        stripeCheckout: {
          successUrl: `${origin}/checkout/result`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({ shipping: 0, discount: 2300, tax: 0 }),
        },
      }),
    ],
    storage: createPgliteStorage,
    dataDir: dataDirectory,
    auth: { getUser: () => null },
  });

  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 2300,
    inventory: 1,
    published: true,
  });

  const firstSession = "shopper=alice-primary";
  const add = await operation(
    "tancommerceSetCartItem",
    { variantId: "mug-sand", quantity: 1 },
    firstSession,
    "POST",
  );
  assert.equal(add.status, 200);
  const quote = await operation("tancommerceGetCheckoutQuote", {}, firstSession);
  assert.equal(quote.status, 200);
  const quoteBody = await quote.json();
  assert.equal(quoteBody.result.payableAmount, 0);
  const confirmed = await operation(
    "tancommerceConfirmCheckout",
    { quoteVersion: quoteBody.result.version, requestId: randomUUID() },
    firstSession,
    "POST",
  );
  assert.equal(confirmed.status, 200);
  const orderId = (await confirmed.json()).result.id;

  const returningSession = "shopper=alice-returning";
  const orders = await operation("tancommerceListMyOrders", { limit: 25 }, returningSession);
  assert.equal(orders.status, 200);
  assert.ok(
    (await orders.json()).result.items.some(({ orderId: listedId }) => listedId === orderId),
    "the host maps Alice's second session to the same opaque account owner",
  );
  const ownOrder = await operation("tancommerceGetMyOrder", { orderId }, returningSession);
  assert.equal(ownOrder.status, 200);

  const foreignOrders = await operation("tancommerceListMyOrders", { limit: 25 }, "shopper=bob");
  assert.equal(foreignOrders.status, 200);
  assert.ok(
    !(await foreignOrders.json()).result.items.some(
      ({ orderId: listedId }) => listedId === orderId,
    ),
    "a different host identity never sees Alice's order in its list",
  );
  const foreignOrder = await operation("tancommerceGetMyOrder", { orderId }, "shopper=bob");
  assert.equal(foreignOrder.status, 404);

  const anonymousOrders = await operation("tancommerceListMyOrders", { limit: 25 }, undefined);
  assert.equal(anonymousOrders.status, 401);
  process.stdout.write(
    "Published tancommerce@0.1.1 host-resolved identity and order-history checks passed.\n",
  );
} finally {
  await closeStore();
  if (dataDirectory) {
    await rm(dataDirectory, { recursive: true, force: true });
  }
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://fulfillment-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-fulfillment-host-"));
const cookie = (request, name) =>
  request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
function operation(name, input, session, method = "POST") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: {
        origin,
        "content-type": "application/json",
        ...(session ? { cookie: session } : null),
      },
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
    auth: {
      getUser: ({ request }) =>
        cookie(request, "staff") === "admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) => {
          const shopper = cookie(request, "shopper");
          return shopper ? `guest:${shopper}` : null;
        },
        stripeCheckout: {
          successUrl: `${origin}/result`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({ shipping: 0, discount: 4600, tax: 0 }),
        },
        orderAdministration: {
          authorize: ({ session }) => session.user?.id === "staff-admin",
          listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
        },
      }),
    ],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-blue", {
    product: "mug",
    sku: "BLUE",
    currency: "USD",
    priceCents: 2300,
    inventory: 2,
    published: true,
  });
  const shopper = "shopper=buyer";
  assert.equal(
    (await operation("tancommerceSetCartItem", { variantId: "mug-blue", quantity: 2 }, shopper))
      .status,
    200,
  );
  const quote = await operation("tancommerceGetCheckoutQuote", {}, shopper, "GET");
  assert.equal(quote.status, 200);
  const priced = (await quote.json()).result;
  assert.equal(priced.payableAmount, 0);
  const checkout = await operation(
    "tancommerceConfirmCheckout",
    { quoteVersion: priced.version, requestId: randomUUID() },
    shopper,
  );
  assert.equal(checkout.status, 200);
  const orderId = (await checkout.json()).result.id;
  const input = {
    orderId,
    requestId: randomUUID(),
    lines: [{ variantId: "mug-blue", quantity: 1 }],
    tracking: { carrier: "Parcel", number: "FIRST", url: "https://carrier.example.test/FIRST" },
  };
  assert.ok(
    [401, 403].includes(
      (await operation("tancommerceRecordAdminOrderFulfillment", input, shopper)).status,
    ),
  );
  const first = await operation("tancommerceRecordAdminOrderFulfillment", input, "staff=admin");
  assert.equal(first.status, 200);
  assert.equal((await first.json()).result.complete, false);
  const retry = await operation("tancommerceRecordAdminOrderFulfillment", input, "staff=admin");
  assert.equal(retry.status, 200);
  const second = await operation(
    "tancommerceRecordAdminOrderFulfillment",
    { ...input, requestId: randomUUID(), tracking: { carrier: "Parcel", number: "SECOND" } },
    "staff=admin",
  );
  assert.equal(second.status, 200);
  const secondResult = (await second.json()).result;
  assert.equal(secondResult.complete, true);
  const shopperDetail = await operation("tancommerceGetMyOrder", { orderId }, shopper, "GET");
  assert.equal(shopperDetail.status, 200);
  assert.equal((await shopperDetail.json()).result.shipments.length, 2);
  const foreignDetail = await operation(
    "tancommerceGetMyOrder",
    { orderId },
    "shopper=other",
    "GET",
  );
  assert.equal(foreignDetail.status, 404);
  const voided = await operation(
    "tancommerceVoidAdminOrderFulfillment",
    {
      orderId,
      fulfillmentId: secondResult.record.requestId,
      requestId: randomUUID(),
    },
    "staff=admin",
  );
  assert.equal(voided.status, 200);
  const detail = await operation("tancommerceGetAdminOrder", { orderId }, "staff=admin", "GET");
  assert.equal(detail.status, 200);
  const order = (await detail.json()).result;
  assert.equal(order.status, "processing");
  assert.equal(order.fulfillments.length, 2);
  assert.ok(order.fulfillments[1].voided);
  const afterVoid = await operation("tancommerceGetMyOrder", { orderId }, shopper, "GET");
  assert.equal(afterVoid.status, 200);
  assert.deepEqual((await afterVoid.json()).result.shipments, [
    {
      id: "manual-fulfillment:0",
      status: "Fulfilled · Parcel FIRST",
      trackingUrl: "https://carrier.example.test/FIRST",
    },
  ]);
  process.stdout.write("Built TanCommerce CMS host fulfillment checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

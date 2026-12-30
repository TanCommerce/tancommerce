import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getStorage,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, setMailAdapter, tancommerce } from "tancommerce";

const origin = "https://bulk-email-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-bulk-email-host-"));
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
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === "shopper=buyer" ? "guest:buyer" : null,
        stripeCheckout: {
          successUrl: `${origin}/result`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({ shipping: 0, discount: 2300, tax: 0 }),
        },
        orderAdministration: {
          authorize: ({ session }) => session.user?.id === "staff-admin",
          listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
        },
      }),
    ],
  });
  const messages = [];
  setMailAdapter({
    async send(message) {
      messages.push(message);
      return {};
    },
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
    (await operation("tancommerceSetCartItem", { variantId: "mug-blue", quantity: 1 }, shopper))
      .status,
    200,
  );
  const quote = await operation("tancommerceGetCheckoutQuote", {}, shopper, "GET");
  assert.equal(quote.status, 200);
  const priced = (await quote.json()).result;
  const checkout = await operation(
    "tancommerceConfirmCheckout",
    { quoteVersion: priced.version, requestId: randomUUID() },
    shopper,
  );
  assert.equal(checkout.status, 200);
  const orderId = (await checkout.json()).result.id;
  const storage = await getStorage();
  const order = await storage.getDocument("order", orderId);
  assert.ok(order);
  await commitDocument(
    "order",
    orderId,
    { ...order.doc, customerEmail: "buyer@example.test" },
    {
      expectedRevision: order.doc._revision,
      expectedPendingVersion: 0,
    },
  );
  const requests = [
    { orderId, requestId: randomUUID() },
    { orderId: `checkout-${"b".repeat(64)}`, requestId: randomUUID() },
  ];
  const input = { requests, confirmSend: true };
  const name = "tancommerceBulkSendAdminOrderDetails";
  assert.ok([401, 403].includes((await operation(name, input, shopper)).status));
  assert.equal(
    (await operation(name, { ...input, confirmSend: false }, "staff=admin")).status,
    400,
  );
  const first = await operation(name, input, "staff=admin");
  assert.equal(first.status, 200, await first.clone().text());
  assert.deepEqual(
    (await first.json()).result.results.map((r) => r.status),
    ["queued", "not_found"],
  );
  const retry = await operation(name, input, "staff=admin");
  assert.equal(retry.status, 200);
  assert.deepEqual(
    (await retry.json()).result.results.map((r) => r.status),
    ["already_queued", "not_found"],
  );
  await runEventDispatch();
  const details = messages.filter((message) =>
    message.idempotencyKey?.startsWith("tancommerce-order-details-"),
  );
  assert.equal(details.length, 1);
  assert.equal(details[0].to, "buyer@example.test");
  process.stdout.write("Bulk order details CMS host verification passed.\n");
} finally {
  setMailAdapter(null);
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

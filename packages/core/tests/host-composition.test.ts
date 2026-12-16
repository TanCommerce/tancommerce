import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient } from "@tanstack/cms-client";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { readCatalog } from "../src/catalog.ts";

const origin = "https://independent-host.example.test";
const hostShopper = randomUUID();
const definition = createTancommerceDefinition({ cart: true });
let dataDir: string | undefined;
const hostFetch = async (request: Request) => {
  if (new URL(request.url).pathname === "/host/status") {
    return Response.json({ host: "ready", requestId: request.headers.get("x-host-request-id") });
  }
  return createCmsApiHandler()(request);
};

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("preserves host auth, storage and routes while exposing public catalog and denying private records", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-independent-host-"));

  // This host owns its auth, shopper identity, persistence and request routing.
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    auth: {
      getUser: ({ request }) => {
        const cookie = request.headers.get("cookie");
        if (cookie === "host-admin=yes") {
          return {
            id: "host-admin",
            name: "Host admin",
            email: "admin@example.test",
            role: "admin",
          };
        }
        return cookie === `host-shopper=${hostShopper}`
          ? { id: hostShopper, name: "Host shopper", email: "shopper@example.test" }
          : null;
      },
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === `host-shopper=${hostShopper}` ? hostShopper : null,
      }),
    ],
  });

  await commitDocument("product", "public-mug", { title: "Public mug", published: true });
  await commitDocument("product", "private-variant-parent", {
    title: "Private variant parent",
    published: false,
  });
  await commitDocument("product_variant", "host-private-variant", {
    product: "private-variant-parent",
    sku: "HOST-PRIVATE-VARIANT",
    currency: "USD",
    priceCents: 1379,
    inventory: 5,
    published: true,
  });
  await commitDocument("order", "private-order", {
    status: "pending",
    published: false,
    orderNumber: "TC-PRIVATE-1",
    checkoutAttemptId: "private-attempt-1",
    amount: 1250,
    currency: "USD",
    items: [],
    fulfillmentStatus: "ready",
    customerId: hostShopper,
  });

  const client = (cookie?: string) =>
    createCmsClient({
      baseUrl: origin,
      fetch: (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.set("origin", origin);
        if (cookie) {
          headers.set("cookie", cookie);
        }
        return hostFetch(new Request(request, { headers }));
      },
    });

  const hostResponse = await hostFetch(
    new Request(origin + "/host/status", { headers: { "x-host-request-id": "host-route-1" } }),
  );
  expect(await hostResponse.json()).toEqual({ host: "ready", requestId: "host-route-1" });

  const catalog = await client().list({ collection: "product" });
  expect(catalog.items.map((item) => item.id)).toContain("public-mug");
  const publicVariant = await client().get({
    collection: "product_variant",
    id: "host-private-variant",
  });
  const publicVariants = await client().list({ collection: "product_variant" });
  const shopperVariant = await client(`host-shopper=${hostShopper}`).get({
    collection: "product_variant",
    id: "host-private-variant",
  });
  expect(JSON.stringify([publicVariant, publicVariants, shopperVariant])).not.toContain(
    "HOST-PRIVATE-VARIANT",
  );
  expect(JSON.stringify([publicVariant, publicVariants, shopperVariant])).not.toContain(
    "private-variant-parent",
  );
  expect(JSON.stringify([publicVariant, publicVariants, shopperVariant])).not.toContain(
    "priceCents",
  );
  const staffVariant = await client("host-admin=yes").get({
    collection: "product_variant",
    id: "host-private-variant",
  });
  expect(staffVariant?.doc).toMatchObject({ sku: "HOST-PRIVATE-VARIANT", priceCents: 1379 });
  const anonymousWrite = await hostFetch(
    new Request(origin + "/api/cms/v1/ops/save", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        collection: "product",
        id: "forged-external",
        doc: {
          title: "Forged",
          productType: "external",
          externalUrl: "https://seller.example/forged",
          published: true,
        },
        publish: true,
      }),
    }),
  );
  expect(anonymousWrite.status).toBe(401);
  const external = await client("host-admin=yes").save({
    collection: "product",
    id: "host-external",
    doc: {
      title: "Host external",
      productType: "external",
      externalUrl: "https://seller.example/item",
      published: true,
    },
    publish: true,
  });
  expect(external.doc.productType).toBe("external");
  const publicProducts = await client().list({ collection: "product" });
  expect(JSON.stringify(publicProducts)).not.toContain("https://seller.example/item");
  expect(await readCatalog()).toContainEqual(
    expect.objectContaining({
      id: "host-external",
      variants: [],
      external: expect.objectContaining({ url: "https://seller.example/item" }),
    }),
  );
  await commitDocument("product_variant", "host-external-variant", {
    product: "host-external",
    sku: "HOST-EXTERNAL",
    currency: "USD",
    priceCents: 1250,
    inventory: 1,
    published: true,
  });
  const attempted = await hostFetch(
    new Request(origin + "/api/cms/v1/ops/tancommerceSetCartItem", {
      method: "POST",
      headers: {
        origin,
        cookie: `host-shopper=${hostShopper}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ variantId: "host-external-variant", quantity: 1 }),
    }),
  );
  expect(attempted.status).toBe(404);
  await commitDocument("product_variant", "host-simple-variant", {
    product: "public-mug",
    sku: "HOST-SIMPLE",
    currency: "USD",
    priceCents: 1200,
    inventory: 2,
    published: true,
  });
  const ordinary = await hostFetch(
    new Request(origin + "/api/cms/v1/ops/tancommerceSetCartItem", {
      method: "POST",
      headers: {
        origin,
        cookie: `host-shopper=${hostShopper}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ variantId: "host-simple-variant", quantity: 1 }),
    }),
  );
  expect(ordinary.status).toBe(200);
  expect(await ordinary.json()).toMatchObject({
    result: { items: [{ variantId: "host-simple-variant", quantity: 1 }] },
  });
  const privateOrders = await client().list({ collection: "order" });
  expect(privateOrders.items).toEqual([]);
}, 15_000);

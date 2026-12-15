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
      getUser: ({ request }) =>
        request.headers.get("cookie") === `host-shopper=${hostShopper}`
          ? { id: hostShopper, name: "Host shopper", email: "shopper@example.test" }
          : null,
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
  const privateOrders = await client().list({ collection: "order" });
  expect(privateOrders.items).toEqual([]);
});

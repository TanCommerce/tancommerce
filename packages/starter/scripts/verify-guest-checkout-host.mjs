import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://guest-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-guest-host-"));
function operation(name, input = {}, cookie = "", method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : null) },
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
        resolveShopperKind: () => "guest",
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
  assert.equal(
    (
      await operation(
        "tancommerceSetCartItem",
        { variantId: "mug-blue", quantity: 1 },
        "shopper=buyer",
        "POST",
      )
    ).status,
    200,
  );
  assert.equal((await operation("tancommerceGetCheckoutQuote", {}, "shopper=buyer")).status, 200);
  const policy = { guestCheckoutEnabled: false, expectedVersion: "0" };
  assert.equal(
    (await operation("tancommerceSaveGuestCheckoutSettings", policy, "shopper=buyer", "POST"))
      .status,
    403,
  );
  assert.equal(
    (await operation("tancommerceSaveGuestCheckoutSettings", policy, "staff=admin", "POST")).status,
    200,
  );
  const denied = await operation("tancommerceGetCheckoutQuote", {}, "shopper=buyer");
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.details.reason, "ACCOUNT_REQUIRED");
  assert.equal(
    (await operation("tancommerceSaveGuestCheckoutSettings", policy, "staff=admin", "POST")).status,
    409,
  );
  process.stdout.write("Built TanCommerce CMS guest checkout checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

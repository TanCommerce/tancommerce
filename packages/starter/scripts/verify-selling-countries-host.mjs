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

const origin = "https://selling-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-selling-host-"));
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
        stripeCheckout: {
          successUrl: `${origin}/result`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({ shipping: 0, discount: 0, tax: 0 }),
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
  const policy = { policy: { mode: "include", countries: ["US"] }, expectedVersion: "0" };
  assert.equal(
    (await operation("tancommerceSaveSellingCountriesSettings", policy, "shopper=buyer", "POST"))
      .status,
    403,
  );
  assert.equal(
    (await operation("tancommerceSaveSellingCountriesSettings", policy, "staff=admin", "POST"))
      .status,
    200,
  );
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
  const missing = await operation("tancommerceGetCheckoutQuote", {}, "shopper=buyer");
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).error.details.reason, "SELLING_COUNTRY_REQUIRED");
  for (const [country, status] of [
    ["CA", 409],
    ["US", 200],
  ]) {
    assert.equal(
      (
        await operation(
          "tancommerceSetCheckoutBillingDestination",
          { destination: { country } },
          "shopper=buyer",
          "POST",
        )
      ).status,
      200,
    );
    assert.equal(
      (await operation("tancommerceGetCheckoutQuote", {}, "shopper=buyer")).status,
      status,
    );
  }
  process.stdout.write("Built TanCommerce CMS selling country checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

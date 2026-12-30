import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  getAs,
  publicContext,
  saveAs,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import { createCmsCheckoutTaxResolvers } from "../src/checkout-tax.server.ts";

const origin = "https://product-tax-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-product-tax-host-"));
const staff = accessContext({
  mode: "edit",
  session: {
    isAuthenticated: true,
    isAdmin: true,
    role: "admin",
    user: { id: "staff" },
    permissions: ["content.read", "content.write", "content.publish"],
  },
});
function operation(name, input, method = "GET") {
  const url = new URL("/api/cms/v1/ops/" + name, origin);
  if (method === "GET" && input) {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: { origin, "content-type": "application/json", cookie: "shopper=test" },
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}
async function assign(taxClass, taxStatus = "taxable") {
  return saveAs(staff, {
    collection: "product",
    id: "mug",
    publish: true,
    doc: { title: "Mug", published: true, taxClass, taxStatus },
  });
}
async function quote() {
  const response = await operation("tancommerceGetCheckoutQuote");
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).result;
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
          ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === "shopper=test" ? "shopper:test" : null,
        stripeCheckout: {
          successUrl: origin + "/success",
          cancelUrl: origin + "/cancel",
          ...createCmsCheckoutTaxResolvers({
            resolveDestination: () => ({ country: "GB" }),
            resolveShippingAmount: () => 0,
            priceBasis: "exclusive",
          }),
        },
      }),
    ],
  });
  await commitDocument("tax_class", "reduced", {
    name: "Reduced",
    slug: "reduced",
    published: true,
  });
  for (const [id, taxClass, rateBps] of [
    ["standard-rate", "", 2000],
    ["reduced-rate", "reduced", 500],
  ]) {
    await commitDocument("tax_rate", id, {
      name: id,
      country: "GB",
      rateBps,
      priority: 1,
      taxClass,
      published: true,
    });
  }
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-1", {
    product: "mug",
    sku: "MUG",
    currency: "USD",
    priceCents: 10_000,
    inventory: 10,
    published: true,
  });
  const added = await operation(
    "tancommerceSetCartItem",
    { variantId: "mug-1", quantity: 1 },
    "POST",
  );
  assert.equal(added.status, 200, await added.clone().text());
  const standard = await quote();
  assert.equal(standard.adjustments.tax, 2000);
  await assert.rejects(
    saveAs(publicContext(), {
      collection: "product",
      id: "mug",
      doc: { taxClass: "reduced" },
    }),
    { code: "UNAUTHORIZED" },
  );
  await assign("reduced");
  const reduced = await quote();
  assert.equal(reduced.adjustments.tax, 500);
  assert.notEqual(reduced.version, standard.version);
  const publicProduct = await getAs(publicContext(), { collection: "product", id: "mug" });
  assert.equal(publicProduct.doc.taxClass, undefined);
  assert.equal(publicProduct.doc.taxStatus, undefined);
  await assign("reduced", "none");
  assert.equal((await quote()).adjustments.tax, 0);
  await assign("missing");
  const invalid = await operation("tancommerceGetCheckoutQuote");
  assert.equal(invalid.status, 409, await invalid.clone().text());
  process.stdout.write("Product tax assignment CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

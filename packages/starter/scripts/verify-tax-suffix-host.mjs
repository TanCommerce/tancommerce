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
import { readCatalog } from "tancommerce/catalog";
import { loadCatalogTaxPricePresentation } from "../src/catalog-tax-display.server.ts";

const origin = "https://tax-suffix-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-tax-suffix-host-"));
function operation(name, input = {}, staff = false, method = "GET") {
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
        ...(staff ? { cookie: "staff=admin" } : null),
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
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
  await commitDocument("product", "taxable-mug", {
    title: "Taxable mug",
    taxStatus: "taxable",
    published: true,
  });
  await commitDocument("product_variant", "taxable-mug-1", {
    product: "taxable-mug",
    sku: "TAXABLE",
    currency: "USD",
    priceCents: 2300,
    published: true,
  });
  await commitDocument("product", "untaxed-mug", {
    title: "Untaxed mug",
    taxStatus: "none",
    published: true,
  });
  await commitDocument("product_variant", "untaxed-mug-1", {
    product: "untaxed-mug",
    sku: "UNTAXED",
    currency: "USD",
    priceCents: 2300,
    published: true,
  });
  await commitDocument("tax_rate", "gb-standard", {
    name: "UK standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    published: true,
  });
  const initial = await operation("tancommerceGetTaxSettings", {}, true);
  assert.equal(initial.status, 200);
  const { result: settings } = await initial.json();
  const { version, checkoutReady: _ready, ...values } = settings;
  const input = {
    ...values,
    calculationBasedOn: "base",
    shopTaxAddress: { country: "GB" },
    priceBasis: "inclusive",
    taxDisplayShop: "inclusive",
    priceDisplaySuffix: "{price_including_tax} incl / {price_excluding_tax} excl",
    expectedVersion: version,
  };
  assert.equal((await operation("tancommerceSaveTaxSettings", input, false, "POST")).status, 403);
  assert.equal(
    (
      await operation(
        "tancommerceSaveTaxSettings",
        { ...input, priceDisplaySuffix: "{unknown}" },
        true,
        "POST",
      )
    ).status,
    400,
  );
  assert.equal((await operation("tancommerceSaveTaxSettings", input, true, "POST")).status, 200);
  assert.equal((await operation("tancommerceSaveTaxSettings", input, true, "POST")).status, 409);
  const request = new Request(origin + "/products");
  const result = await loadCatalogTaxPricePresentation(request, await readCatalog());
  assert.equal(result.taxDisplayUnavailable, false);
  assert.equal(result.priceDisplaySuffix, "");
  const taxable = result.products.find(({ id }) => id === "taxable-mug");
  const untaxed = result.products.find(({ id }) => id === "untaxed-mug");
  assert.deepEqual(taxable?.variants[0]?.taxPriceSuffix, {
    template: input.priceDisplaySuffix,
    includingTax: { currency: "USD", amount: 2300 },
    excludingTax: { currency: "USD", amount: 1917 },
  });
  assert.equal(untaxed?.variants[0]?.taxPriceSuffix, undefined);
  process.stdout.write("Tax suffix CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

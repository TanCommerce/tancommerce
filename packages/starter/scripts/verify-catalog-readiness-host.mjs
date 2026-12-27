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

const origin = "https://catalog-readiness-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-catalog-readiness-host-"));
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
  const definition = createTancommerceDefinition();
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
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product", "readiness-product", {
    title: "Readiness product",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "readiness-variant", {
    product: "readiness-product",
    sku: "READINESS",
    currency: "USD",
    priceCents: 0,
    gtin: "",
    published: true,
  });
  await commitDocument("product", "readiness-hidden", {
    title: "Hidden",
    catalogVisibility: "hidden",
    published: true,
  });
  const read = "tancommerceGetCatalogReadiness";
  assert.equal((await operation(read)).status, 403);
  const response = await operation(read, {}, true);
  assert.equal(response.status, 200);
  const result = (await response.json()).result;
  assert.equal(result.scope, "local_catalog");
  assert.deepEqual(result.items, [
    {
      productId: "readiness-product",
      issues: [
        { variantId: "readiness-variant", code: "missing_gtin" },
        { variantId: "readiness-variant", code: "missing_price" },
      ],
    },
  ]);
  process.stdout.write("Catalog readiness host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

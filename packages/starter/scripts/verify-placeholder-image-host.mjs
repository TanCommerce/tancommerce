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
import { readCatalogProduct } from "tancommerce/catalog";

const origin = "https://placeholder-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-placeholder-host-"));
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
  const read = "tancommerceGetPlaceholderImageSettings";
  const save = "tancommerceSavePlaceholderImageSettings";
  const initial = await operation(read, {}, true);
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).result, { image: "", version: "0" });
  const input = { image: "/api/media/placeholder", expectedVersion: "0" };
  assert.equal((await operation(save, input, false, "POST")).status, 403);
  assert.equal(
    (await operation(save, { ...input, image: "https://example.test/image" }, true, "POST")).status,
    400,
  );
  const saved = await operation(save, input, true, "POST");
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).result, { image: input.image, version: "1" });
  assert.equal((await operation(save, input, true, "POST")).status, 409);
  await commitDocument("product", "plain", {
    title: "Plain",
    productType: "external",
    externalUrl: "https://example.com",
    published: true,
  });
  assert.equal((await readCatalogProduct("plain"))?.placeholderImage, input.image);
  process.stdout.write("Built TanCommerce CMS placeholder-image checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

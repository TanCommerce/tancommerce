import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://profile-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-profile-host-"));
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
  const initial = await operation("tancommerceGetStoreProfile");
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).result, { name: "TanCommerce" });
  const input = { name: "Clay Shop", expectedVersion: "0" };
  const denied = await operation("tancommerceSaveStoreProfileSettings", input, false, "POST");
  assert.equal(denied.status, 403);
  const saved = await operation("tancommerceSaveStoreProfileSettings", input, true, "POST");
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).result, { name: "Clay Shop", version: "1" });
  const stale = await operation("tancommerceSaveStoreProfileSettings", input, true, "POST");
  assert.equal(stale.status, 409);
  const publicProfile = await operation("tancommerceGetStoreProfile");
  assert.deepEqual((await publicProfile.json()).result, { name: "Clay Shop" });
  process.stdout.write("Built TanCommerce CMS store profile checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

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

const origin = "https://currency-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-currency-host-"));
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
  const initial = await operation("tancommerceGetCurrencyPresentation");
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).result.position, "left");
  const settings = {
    position: "right_space",
    decimalSeparator: ",",
    groupSeparator: ".",
    fractionDigits: 2,
  };
  const input = { settings, expectedVersion: "0" };
  const denied = await operation(
    "tancommerceSaveCurrencyPresentationSettings",
    input,
    false,
    "POST",
  );
  assert.equal(denied.status, 403);
  const saved = await operation("tancommerceSaveCurrencyPresentationSettings", input, true, "POST");
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).result, { settings, version: "1" });
  const stale = await operation("tancommerceSaveCurrencyPresentationSettings", input, true, "POST");
  assert.equal(stale.status, 409);
  const publicSettings = await operation("tancommerceGetCurrencyPresentation");
  assert.deepEqual((await publicSettings.json()).result, settings);
  process.stdout.write("Built TanCommerce CMS currency presentation checks passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

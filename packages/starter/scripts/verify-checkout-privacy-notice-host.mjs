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

const origin = "https://privacy-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-privacy-host-"));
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
  for (const kind of ["Checkout", "Registration"]) {
    const read = "tancommerceGet" + kind + "PrivacyNotice";
    const save = "tancommerceSave" + kind + "PrivacyNoticeSettings";
    const input = { notice: "Privacy notice for " + kind, expectedVersion: "0" };
    assert.deepEqual((await (await operation(read)).json()).result, { notice: "" });
    assert.equal((await operation(save, input, false, "POST")).status, 403);
    assert.equal((await operation(save, input, true, "POST")).status, 200);
    assert.equal((await operation(save, input, true, "POST")).status, 409);
    assert.deepEqual((await (await operation(read)).json()).result, { notice: input.notice });
    assert.equal(
      (await operation(save, { notice: "", expectedVersion: "1" }, true, "POST")).status,
      200,
    );
    assert.deepEqual((await (await operation(read)).json()).result, { notice: "" });
  }
  process.stdout.write("Privacy notice host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

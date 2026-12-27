import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import {
  createTancommerceDefinition,
  tancommerce,
  loadOrderRetentionPolicy,
  planOrderRetention,
  orderRetentionPolicySchema,
} from "tancommerce";

const origin = "https://retention-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-retention-host-"));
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
  const read = "tancommerceGetOrderRetentionSettings";
  const save = "tancommerceSaveOrderRetentionSettings";
  const initial = (await (await operation(read, {}, true)).json()).result;
  const policy = orderRetentionPolicySchema.parse({
    ...initial.policy,
    fulfilled: { amount: 1, unit: "months" },
  });
  const input = { policy, expectedVersion: initial.version };
  assert.equal((await operation(read)).status, 403);
  assert.equal((await operation(save, input, false, "POST")).status, 403);
  assert.equal((await operation(save, input, true, "POST")).status, 200);
  assert.equal((await operation(save, input, true, "POST")).status, 409);
  assert.deepEqual(await loadOrderRetentionPolicy(), policy);
  const at = Date.parse("2026-01-31T12:00:00Z");
  const now = Date.parse("2026-02-28T12:00:00Z");
  assert.equal(
    planOrderRetention({
      policy,
      status: "fulfilled",
      paymentStatus: "paid",
      statusChangedAt: at,
      now,
      onHold: false,
    }).action,
    "anonymize",
  );
  assert.equal(
    planOrderRetention({
      policy,
      status: "processing",
      paymentStatus: "paid",
      statusChangedAt: at,
      now,
      onHold: false,
    }).action,
    "retain",
  );
  process.stdout.write("Order retention policy host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

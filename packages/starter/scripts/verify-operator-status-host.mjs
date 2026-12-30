import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms, defineEventHandler } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, runEventDispatch } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://operator-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-operator-host-"));
const handlerId = "tancommerce.host-test-failure";
const scheduleId = "tancommerce.host-test-schedule";

function read(staff) {
  return createCmsApiHandler()(
    new Request(origin + "/api/cms/v1/ops/tancommerceGetOperatorStatus", {
      headers: new Headers(staff ? { cookie: "staff=admin" } : undefined),
    }),
  );
}

function enable(id, staff) {
  return createCmsApiHandler()(
    new Request(origin + "/api/cms/v1/ops/tancommerceEnableOperatorHandler", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=admin" } : null),
      },
      body: JSON.stringify({ handlerId: id }),
    }),
  );
}

try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    events: { dispatch: "manual" },
    storage: createPgliteStorage,
    logger: { warn() {}, error() {} },
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    eventHandlers: [
      defineEventHandler({
        id: handlerId,
        on: "document.created",
        collection: "product",
        maxAttempts: 1,
        disableAfter: 1,
        async run() {
          throw new Error("private-provider-token");
        },
      }),
      defineEventHandler({ id: scheduleId, on: "cron", schedule: "0 * * * *", async run() {} }),
    ],
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => null,
        operatorStatus: { handlerIds: [handlerId, scheduleId], allowEnable: true },
      }),
    ],
  });
  await commitDocument("product", "private-product", { title: "Private title", published: true });
  await runEventDispatch();
  assert.equal((await read(false)).status, 403);
  const response = await read(true);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.text();
  assert.doesNotMatch(body, /private-provider-token|Private title|private-product/);
  const { result } = JSON.parse(body);
  assert.ok(result.handlers.some((handler) => handler.id === handlerId && handler.disabled));
  assert.ok(result.schedules.some((schedule) => schedule.handlerId === scheduleId));
  assert.ok(
    result.failures.some((failure) =>
      failure.handlers.some((handler) => handler.handlerId === handlerId && handler.attempts === 1),
    ),
  );
  assert.equal((await enable(handlerId, false)).status, 403);
  assert.equal((await enable("tancommerce.unlisted", true)).status, 403);
  const enabled = await enable(handlerId, true);
  assert.equal(enabled.status, 200, await enabled.clone().text());
  assert.deepEqual(await enabled.json(), {
    result: { handlerId, enabled: true, changed: true, replayed: false },
  });
  const after = await (await read(true)).json();
  assert.ok(after.result.handlers.some((handler) => handler.id === handlerId && !handler.disabled));
  process.stdout.write("Operator status CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}

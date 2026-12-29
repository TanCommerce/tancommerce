import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms, defineEventHandler } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, runEventDispatch } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

const read = (staff: boolean) =>
  createCmsApiHandler()(
    new Request("https://store.example.test/api/cms/v1/ops/tancommerceGetOperatorStatus", {
      headers: staff ? { cookie: "staff=yes" } : {},
    }),
  );
const enable = (id: string, staff: boolean) =>
  createCmsApiHandler()(
    new Request("https://store.example.test/api/cms/v1/ops/tancommerceEnableOperatorHandler", {
      method: "POST",
      headers: {
        origin: "https://store.example.test",
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=yes" } : null),
      },
      body: JSON.stringify({ handlerId: id }),
    }),
  );

it("shows redacted allowlisted handler status and enables future processing without replay", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tc-operator-status-"));
  const handlerId = "tancommerce.test-failure";
  const scheduleId = "tancommerce.test-schedule";
  try {
    const definition = createTancommerceDefinition({ cart: true });
    const connectionString = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      events: { dispatch: "manual" },
      storage: connectionString
        ? createPostgresStorage({
            connectionString,
            prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
          })
        : createPgliteStorage,
      logger: { warn() {}, error() {} },
      auth: {
        getUser: ({ request }) =>
          request.headers.get("cookie") === "staff=yes"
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
            throw new Error("private-token");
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
    expect((await read(false)).status).toBe(403);
    const response = await read(true);
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.text();
    expect(body).not.toMatch(/private-token|Private title|private-product/);
    const parsed: {
      result: {
        handlers: Array<{ id: string; disabled: boolean }>;
        schedules: Array<{ handlerId: string }>;
        failures: Array<{ handlers: Array<{ handlerId: string }> }>;
      };
    } = JSON.parse(body);
    expect(parsed.result.handlers).toContainEqual({ id: handlerId, disabled: true });
    expect(parsed.result.schedules).toEqual([expect.objectContaining({ handlerId: scheduleId })]);
    expect(parsed.result.failures).toEqual([
      expect.objectContaining({ handlers: [{ handlerId, attempts: 1 }] }),
    ]);
    expect((await enable(handlerId, false)).status).toBe(403);
    expect((await enable("tancommerce.unlisted", true)).status).toBe(403);
    const enabled = await enable(handlerId, true);
    expect(enabled.status, await enabled.clone().text()).toBe(200);
    expect(await enabled.json()).toEqual({
      result: { handlerId, enabled: true, changed: true, replayed: false },
    });
    const after = await (await read(true)).text();
    expect(after).toContain('"disabled":false');
    expect(after).toContain(handlerId);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

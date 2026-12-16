import { randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, getStorage } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { getCheckoutStorage } from "../src/checkout-store.ts";

const origin = "https://host.example.test";
const plugin = createTancommerceDefinition({ cart: true });
const definition = defineCmsDefinition({ collections: [], plugins: [plugin] });
const runtime = () => tancommerce({ definition: plugin, resolveCartOwner: () => "host-shopper" });

function confirm() {
  return createCmsApiHandler()(
    new Request(origin + "/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: "a".repeat(64), requestId: randomUUID() }),
    }),
  );
}

it("gives actionable guidance when checkout storage is missing", async () => {
  defineCms(definition, { blockTypes: [], plugins: [runtime()] });
  try {
    const response = await confirm();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.json()).toMatchObject({
      error: { code: "NOT_CONFIGURED", message: expect.stringContaining("createPostgresStorage") },
    });
  } finally {
    await closeStore();
  }
});

it("rejects read-only, non-atomic and unsupported stores before any checkout or Stripe write", async () => {
  const pool = createPglitePool();
  const storage = createPostgresStorage({
    pool,
    prefix: "badstore_",
    acquisitionTimeoutMs: 30_000,
  });
  defineCms(definition, {
    blockTypes: [],
    storage,
    events: { dispatch: "manual" },
    plugins: [runtime()],
  });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    await getStorage();
    for (const [property, value] of [
      ["readOnly", true],
      ["transactionMode", "batch"],
      ["name", "unsupported"],
    ] as const) {
      const original = Object.getOwnPropertyDescriptor(storage, property);
      Object.defineProperty(storage, property, { configurable: true, value });
      try {
        const response = await confirm();
        expect(await response.json()).toMatchObject({
          error: { code: "NOT_CONFIGURED", message: expect.stringContaining("Postgres") },
        });
      } finally {
        if (original) {
          Object.defineProperty(storage, property, original);
        } else {
          Reflect.deleteProperty(storage, property);
        }
      }
    }
    expect(
      (await storage.queryDocuments({ collections: ["checkout_attempt"] })).items,
    ).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await closeStore();
    await pool.end();
  }
}, 20_000);

it("fails closed when uniqueness readiness does not complete", async () => {
  const pool = createPglitePool();
  const storage = createPostgresStorage({ pool, prefix: "stuckunique_" });
  defineCms(definition, {
    blockTypes: [],
    storage,
    events: { dispatch: "manual" },
    plugins: [runtime()],
  });
  try {
    await getStorage();
    vi.spyOn(storage, "ensureUniqueIndexes").mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const checkoutStorageError = getCheckoutStorage().then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await checkoutStorageError).toMatchObject({
      message: expect.stringContaining("unique indexes"),
    });
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await closeStore();
    await pool.end();
  }
}, 20_000);

it("rejects checkout if database uniqueness cannot be guaranteed", async () => {
  const pool = createPglitePool();
  const storage = createPostgresStorage({
    pool,
    prefix: "failedunique_",
    acquisitionTimeoutMs: 30_000,
  });
  defineCms(definition, {
    blockTypes: [],
    storage,
    events: { dispatch: "manual" },
    plugins: [runtime()],
  });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    await getStorage();
    const ensure = vi
      .spyOn(storage, "ensureUniqueIndexes")
      .mockRejectedValue(new Error("database refused index"));
    const response = await confirm();
    expect(await response.json()).toMatchObject({
      error: { code: "NOT_CONFIGURED", message: expect.stringContaining("unique") },
    });
    expect(ensure).toHaveBeenCalled();
    expect(
      (await storage.queryDocuments({ collections: ["checkout_attempt"] })).items,
    ).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    ensure.mockRestore();
    const retried = await confirm();
    expect(await retried.json()).toMatchObject({ error: { code: "CONFLICT" } });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await closeStore();
    await pool.end();
  }
}, 20_000);

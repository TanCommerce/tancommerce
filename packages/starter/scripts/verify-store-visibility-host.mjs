import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "tancommerce-visibility-host-"));
const env = {
  ...process.env,
  NODE_ENV: "production",
  TANCOMMERCE_DATA_DIR: directory,
  HOST: "127.0.0.1",
};
delete env.DATABASE_URL;
delete env.DATABASE_URL_UNPOOLED;

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
  return address.port;
}

async function withHost(run) {
  const port = await freePort();
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd,
    env: { ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-8000);
  });
  child.stderr.on("data", (chunk) => {
    output = (output + chunk).slice(-8000);
  });
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
  });
  try {
    const origin = "http://127.0.0.1:" + port;
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null) {
        throw new Error("Starter exited early. " + output);
      }
      try {
        await fetch(origin, { signal: AbortSignal.timeout(2000) });
        ready = true;
        break;
      } catch {
        await delay(250);
      }
    }
    assert(ready, "Starter did not start. " + output);
    await run(origin);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
}

try {
  await withHost(async (origin) => {
    assert.equal((await fetch(origin)).status, 200);
  });
  const seed = `
    import { defineCms } from '@tanstack/cms-core';
    import { defineCmsDefinition } from '@tanstack/cms-core/definition';
    import { commitDocument, closeStore } from '@tanstack/cms-core/server';
    import { createPgliteStorage } from '@tanstack/cms-store-postgres/pglite';
    import { createTancommerceDefinition, tancommerce } from 'tancommerce';
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      dataDir: process.env.TANCOMMERCE_DATA_DIR, blockTypes: [], storage: createPgliteStorage,
      plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
    });
    await commitDocument('store_settings', 'store-visibility', {
      key: 'store_visibility', valueJson: JSON.stringify({ mode: 'private', scope: 'site' }), published: false,
    });
    await closeStore();
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", seed], { cwd, env });
  await withHost(async (origin) => {
    for (const path of [
      "/",
      "/products/missing",
      "/checkout",
      "/admin/store-visibility",
      "/api/cms/v1/ops/tancommerceGetStoreProfile",
    ]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 403, path);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
    const callback = await fetch(origin + "/api/paystack/webhook", { method: "POST" });
    assert.notEqual(await callback.text(), "Store is private.");
  });
  process.stdout.write("Built starter visibility checks passed.\n");
} finally {
  await rm(directory, { recursive: true, force: true });
}

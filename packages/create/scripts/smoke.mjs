import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const temp = mkdtempSync(join(tmpdir(), "tancommerce-starter-"));
const createPackage = resolve(import.meta.dirname, "..");
const corePackage = resolve(createPackage, "../core");
const project = join(temp, "shop");
const useCandidate = process.argv.includes("--candidate");
const digest = (content) => createHash("sha256").update(content).digest("hex");

function run(command, args, cwd = project) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

async function withServer(script, verify) {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((done) => {
    socket.close(done);
  });

  const args =
    script === "dev" ? ["run", script, "--port", String(port), "--strictPort"] : ["run", script];
  const group = process.platform !== "win32";
  const child = spawn("pnpm", args, {
    cwd: project,
    detached: group,
    stdio: "inherit",
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  });
  const exited = once(child, "exit");
  const origin = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && child.exitCode === null) {
      const response = await fetch(origin, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (response?.ok) {
        await verify(origin, await response.text());
        return;
      }
      await delay(350);
    }
    throw new Error(`The scaffolded storefront did not respond during ${script}.`);
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (group) {
        process.kill(-child.pid, "SIGTERM");
      } else {
        child.kill();
      }
    }
    await exited;
  }
}

try {
  const packed = JSON.parse(
    execFileSync("npm", ["pack", createPackage, "--ignore-scripts", "--json"], {
      cwd: temp,
      encoding: "utf8",
    }),
  );
  run(
    "npm",
    [
      "exec",
      "--yes",
      `--package=${join(temp, packed[0].filename)}`,
      "--",
      "create-tancommerce",
      "shop",
    ],
    temp,
  );
  assert.match(readFileSync(join(project, ".gitignore"), "utf8"), /\.tanstack-cms\//);
  let candidate;
  if (useCandidate) {
    const packedCore = JSON.parse(
      execFileSync("pnpm", ["pack", "--ignore-scripts", "--pack-destination", temp, "--json"], {
        cwd: corePackage,
        encoding: "utf8",
      }),
    );
    candidate = resolve(temp, packedCore.filename);
    const manifestPath = join(project, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.tancommerce = `file:${candidate}`;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  run(process.execPath, ["scripts/prepare-cms.mjs"]);
  run("pnpm", ["install", "--no-frozen-lockfile"]);
  const expectedVersion = JSON.parse(readFileSync(join(project, "package.json"), "utf8"))
    .dependencies.tancommerce;
  const installedVersion = JSON.parse(
    readFileSync(join(project, "node_modules/tancommerce/package.json"), "utf8"),
  ).version;
  if (candidate) {
    const expected = execFileSync("tar", ["-xOf", candidate, "package/dist/index.mjs"]);
    const installed = readFileSync(join(project, "node_modules/tancommerce/dist/index.mjs"));
    assert.equal(
      digest(installed),
      digest(expected),
      "The installed core differs from the candidate",
    );
  } else {
    assert.equal(installedVersion, expectedVersion);
  }
  run("pnpm", ["run", "seed:demo"]);

  await withServer("dev", async (origin, catalog) => {
    assert.match(catalog, /DEMO-MUG-SAND/);
    assert.match(catalog, /DEMO-MUG-SLATE/);
    assert.match(catalog, /\$24\.00/);
    assert.match(catalog, /In stock/);
    assert.match(catalog, /Out of stock/);
    const admin = await fetch(`${origin}/admin/content`);
    assert.equal(admin.status, 200);

    const save = await fetch(`${origin}/api/cms/v1/ops/save`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        collection: "product_variant",
        id: "demo-stoneware-mug-sand",
        doc: { priceCents: 2900, published: true },
        publish: true,
      }),
    });
    const result = await save.text();
    assert.equal(save.status, 200, result);
    assert.equal(JSON.parse(result).result.doc.priceCents, 2900);
    const updated = await (await fetch(origin)).text();
    assert.ok(updated.includes("$29.00"), "The storefront did not show the published price.");
  });

  run("pnpm", ["run", "seed:demo"]);
  run("pnpm", ["run", "build"]);
  await withServer("start", (_origin, catalog) => {
    assert.match(catalog, /DEMO-MUG-SAND/);
    assert.match(catalog, /\$29\.00/);
    assert.doesNotMatch(catalog, /\$24\.00/);
  });
  process.stdout.write(
    `Standalone starter passed with ${candidate ? "local candidate" : "published"} tancommerce@${installedVersion}.\n`,
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}

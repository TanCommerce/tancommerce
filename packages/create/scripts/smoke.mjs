import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const temp = mkdtempSync(join(tmpdir(), "tancommerce-starter-"));
const createPackage = resolve(import.meta.dirname, "..");
const corePackage = resolve(createPackage, "../core");
const project = join(temp, "shop");
const useCandidate = process.argv.includes("--candidate");
const digest = (content) => createHash("sha256").update(content).digest("hex");
const stripeFixture = join(temp, "stripe-smoke-fixture.mjs");
if (useCandidate) {
  cpSync(join(import.meta.dirname, "stripe-smoke-fixture.mjs"), stripeFixture);
}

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
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    TANCOMMERCE_SITE_ORIGIN: origin,
    TANCOMMERCE_SHOPPER_SECRET: "local-smoke-secret-not-for-production-1234",
  };
  if (useCandidate) {
    env.STRIPE_SECRET_KEY = "sk_test_generated_fixture";
    env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(stripeFixture).href}`;
  }
  const child = spawn("pnpm", args, {
    cwd: project,
    detached: group,
    stdio: "inherit",
    env,
  });
  const exited = once(child, "exit");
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
  let candidate;
  if (useCandidate) {
    const packedCore = JSON.parse(
      execFileSync("pnpm", ["pack", "--ignore-scripts", "--pack-destination", temp, "--json"], {
        cwd: corePackage,
        encoding: "utf8",
      }),
    );
    candidate = resolve(temp, packedCore.filename);
  }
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
      ...(candidate ? ["--core-tarball", candidate] : []),
    ],
    temp,
  );
  assert.match(readFileSync(join(project, ".gitignore"), "utf8"), /\.tanstack-cms\//);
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
    let shoppers;
    let staleQuote;
    async function operation(name, cookie, input, method = "POST") {
      const url = new URL(`/api/cms/v1/ops/${name}`, origin);
      const headers = { cookie, origin, "content-type": "application/json" };
      if (method === "GET") {
        url.searchParams.set("input", JSON.stringify(input));
      }
      return fetch(url, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(input) : undefined,
      });
    }
    if (candidate) {
      const checkout = await fetch(`${origin}/checkout`);
      assert.equal(checkout.status, 200, "The generated checkout route must be available");
      shoppers = await Promise.all(
        [0, 1].map(async () => {
          const response = await fetch(`${origin}/checkout/cart`, {
            method: "POST",
            headers: { origin },
            body: new URLSearchParams({ variantId: "demo-stoneware-mug-sand" }),
            redirect: "manual",
          });
          assert.equal(response.status, 303);
          const cookie = response.headers.get("set-cookie");
          assert.ok(cookie, "Adding to cart must set a shopper session");
          return cookie.split(";")[0];
        }),
      );
      const quote = await operation("tancommerceGetCheckoutQuote", shoppers[0], {}, "GET");
      assert.equal(quote.status, 200);
      const body = await quote.json();
      assert.equal(body.result.payableAmount, 2400);
      staleQuote = body.result.version;
    }
    const admin = await fetch(`${origin}/admin/content`);
    assert.equal(admin.status, 200);

    const save = await fetch(`${origin}/api/cms/v1/ops/save`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        collection: "product_variant",
        id: "demo-stoneware-mug-sand",
        doc: candidate
          ? { priceCents: 2900, published: true, inventory: 1 }
          : { priceCents: 2900, published: true },
        publish: true,
      }),
    });
    const result = await save.text();
    assert.equal(save.status, 200, result);
    assert.equal(JSON.parse(result).result.doc.priceCents, 2900);
    if (candidate) {
      const stale = await operation("tancommerceConfirmCheckout", shoppers[0], {
        quoteVersion: staleQuote,
        requestId: randomUUID(),
      });
      assert.equal(stale.status, 409, "A changed price must require a fresh review");
      const reviews = await Promise.all(
        shoppers.map(async (cookie) => {
          const response = await operation("tancommerceGetCheckoutQuote", cookie, {}, "GET");
          assert.equal(response.status, 200);
          const body = await response.json();
          assert.equal(body.result.payableAmount, 2900);
          return body.result.version;
        }),
      );
      const confirmations = await Promise.all(
        shoppers.map((cookie, index) =>
          operation("tancommerceConfirmCheckout", cookie, {
            quoteVersion: reviews[index],
            requestId: randomUUID(),
          }),
        ),
      );
      assert.deepEqual(
        confirmations.map((response) => response.status).sort((a, b) => a - b),
        [200, 409],
        "Only one shopper may reserve the last unit",
      );
      const winner = confirmations.findIndex((response) => response.status === 200);
      const confirmed = await confirmations[winner].json();
      const start = async () => {
        const response = await operation("tancommerceStartCheckout", shoppers[winner], {
          checkoutId: confirmed.result.id,
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        return body.result;
      };
      const firstSession = await start();
      const retriedSession = await start();
      assert.deepEqual(retriedSession, firstSession, "Checkout retries must reuse the session");
    }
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

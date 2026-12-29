import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// The generated app must resolve its own dependencies, not the invoking workspace's.
delete process.env.NODE_PATH;

const temp = mkdtempSync(join(tmpdir(), "tancommerce-starter-"));
const createPackage = resolve(import.meta.dirname, "..");
const corePackage = resolve(createPackage, "../core");
const project = join(temp, "shop");
const publishedCreator = process.argv.includes("--published");
const publishedCatalog = process.argv.includes("--published-catalog");
const registryCheckoutRequested = process.argv.includes("--registry-checkout");
const registryCheckout = !publishedCatalog && (publishedCreator || registryCheckoutRequested);
const useCandidate = process.argv.includes("--candidate") || registryCheckout;
const latePayment = process.argv.includes("--late-payment");
const abandonedCart = process.argv.includes("--abandoned-cart");
const guestRecovery = process.argv.includes("--guest-recovery");
const tlsRecovery = process.argv.includes("--tls-recovery");
const liveMail = process.argv.includes("--live-mail");
const shopperEmail = process.env.TANCOMMERCE_SMOKE_EMAIL || "shopper@example.test";
const verifyShutdown = process.argv.includes("--verify-shutdown");
const transportParity = process.argv.includes("--transport-parity");
if (tlsRecovery && !guestRecovery && !abandonedCart) {
  throw new Error("--tls-recovery requires a recovery profile");
}
if (
  liveMail &&
  (!tlsRecovery ||
    !process.env.TANCOMMERCE_SMOKE_EMAIL ||
    !process.env.TANCOMMERCE_SMOKE_FROM ||
    !process.env.TANCOMMERCE_SMOKE_INBOX_PROOF)
) {
  throw new Error("Live mail requires TLS, a sender, a test inbox, and an inbox proof file");
}
if (abandonedCart && (!process.argv.includes("--candidate") || !tlsRecovery || guestRecovery)) {
  throw new Error("--abandoned-cart requires --candidate and --tls-recovery");
}
let tlsPort;
if (tlsRecovery) {
  assert.ok(process.env.TANCOMMERCE_TEST_TLS_CERT && process.env.TANCOMMERCE_TEST_TLS_KEY);
  assert.ok(process.env.NODE_EXTRA_CA_CERTS, "Trust the test certificate with NODE_EXTRA_CA_CERTS");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  tlsPort = socket.address().port;
  await new Promise((done) => {
    socket.close(done);
  });
}
const recoveryOrigin = tlsRecovery ? `https://127.0.0.1:${tlsPort}` : "https://store.example.test";
const mailbox = join(temp, "mailbox.jsonl");
const mailFailure = join(temp, "mail-failure");
const clock = join(temp, "clock-offset");
const digest = (content) => createHash("sha256").update(content).digest("hex");
const publishedCatalogCreatorIntegrity =
  "sha512-a19ZOfvi3F/zWR77+0UOrUona08WnSrsWiPqJAMg9+UquMs8URbD5+ayLVi7SqybkflWszU/e/CTkMoJRb/5Fw==";
const publishedCatalogCoreIntegrity =
  "sha512-XpBExm1g8aW0h4lKMt4vxGgz+/1JCS1f0q42CiS/8lQfrZJosrzjIsvctyw0rvaXiOMIpRAq8OiklFPu7eLPkw==";
const stripeFixture = join(temp, "stripe-smoke-fixture.mjs");
let publishedCatalogEvidence;
if (useCandidate) {
  cpSync(join(import.meta.dirname, "stripe-smoke-fixture.mjs"), stripeFixture);
}

function run(command, args, cwd = project) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

const dispatchError =
  /\[tanstack-cms\] event dispatch (?:failed|initialization failed)|Overlapping nested CMS transactions|CMS Postgres transaction is no longer active/;

async function withServer(script, verify, overrides = {}) {
  const checkDispatch = abandonedCart && Boolean(overrides.TANCOMMERCE_SMOKE_MAILBOX);
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((done) => {
    socket.close(done);
  });

  const development = script !== "start";
  const command = development ? "pnpm" : process.execPath;
  const args = development
    ? ["run", script, "--port", String(port), "--strictPort"]
    : [".output/server/index.mjs"];
  const group = process.platform !== "win32";
  const upstreamOrigin = `http://127.0.0.1:${port}`;
  const useProxy = tlsRecovery && ((guestRecovery && development) || checkDispatch);
  const origin = useProxy ? recoveryOrigin : upstreamOrigin;
  let proxy;
  if (useProxy) {
    proxy = createHttpsServer(
      {
        key: readFileSync(process.env.TANCOMMERCE_TEST_TLS_KEY),
        cert: readFileSync(process.env.TANCOMMERCE_TEST_TLS_CERT),
      },
      (req, res) => {
        const upstream = httpRequest(
          `${upstreamOrigin}${req.url}`,
          {
            method: req.method,
            headers: {
              ...req.headers,
              "x-forwarded-proto": "https",
              "x-forwarded-host": req.headers.host,
            },
          },
          (response) => {
            res.writeHead(response.statusCode, response.headers);
            response.pipe(res);
          },
        );
        upstream.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(502);
          }
          res.end();
        });
        req.pipe(upstream);
      },
    );
    proxy.listen(tlsPort, "127.0.0.1");
    await once(proxy, "listening");
  }
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    TANCOMMERCE_SITE_ORIGIN: guestRecovery ? recoveryOrigin : origin,
    TANCOMMERCE_SHOPPER_SECRET: "local-smoke-secret-not-for-production-1234",
  };
  if (useCandidate) {
    env.STRIPE_SECRET_KEY = "sk_test_generated_fixture";
    env.STRIPE_WEBHOOK_SECRET = "whsec_generated_fixture";
    env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(stripeFixture).href}`;
  }
  if (guestRecovery) {
    env.TANCOMMERCE_RECOVERY_KEY = "local-recovery-secret-not-for-production-1234";
    env.TANCOMMERCE_SMOKE_LIVE_MAIL = liveMail ? "1" : "";
    if (development) {
      env.TANCOMMERCE_SMOKE_MAILBOX = mailbox;
      env.TANCOMMERCE_SMOKE_MAIL_FAIL = mailFailure;
      env.TANCOMMERCE_SMOKE_CLOCK = clock;
    }
  }
  Object.assign(env, overrides);
  const child = spawn(command, args, {
    cwd: project,
    detached: group,
    stdio: checkDispatch ? ["ignore", "inherit", "pipe"] : "inherit",
    env,
  });
  let serverError = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => {
    serverError += chunk;
    process.stderr.write(chunk);
  });
  const exited = once(child, "exit");
  try {
    let verified = false;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && child.exitCode === null) {
      const response = await fetch(origin, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (response?.ok) {
        await verify(origin, await response.text());
        verified = true;
        break;
      }
      await delay(350);
    }
    if (!verified) {
      throw new Error(`The scaffolded storefront did not respond during ${script}.`);
    }
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (group) {
        process.kill(-child.pid, "SIGTERM");
      } else {
        child.kill();
      }
    }
    // Nitro can close its listener while an open PGlite handle keeps Node alive.
    // Bound cleanup to this test-owned process so it cannot be orphaned.
    let forced = false;
    const forceStop = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        forced = true;
        child.kill("SIGKILL");
      }
    }, 8000);
    forceStop.unref();
    try {
      await exited;
    } finally {
      clearTimeout(forceStop);
      if (proxy) {
        proxy.closeAllConnections();
        await new Promise((done) => {
          proxy.close(done);
        });
      }
    }
    if (verifyShutdown && script === "start") {
      assert.equal(forced, false, "Production server did not exit after SIGTERM");
      process.stdout.write("Production server exited after SIGTERM without forced termination.\n");
    }
  }
  if (checkDispatch) {
    assert.doesNotMatch(serverError, dispatchError, "Generated storefront CMS dispatch failed");
  }
}

async function smoke() {
  if (
    (registryCheckout && process.argv.includes("--candidate")) ||
    (publishedCatalog &&
      (publishedCreator || process.argv.includes("--candidate") || registryCheckoutRequested))
  ) {
    throw new Error(
      "Choose either the published catalog profile, a local candidate, or registry checkout",
    );
  }
  let candidate;
  if (registryCheckout) {
    candidate = "registry";
  } else if (useCandidate) {
    const packedCore = JSON.parse(
      execFileSync("pnpm", ["pack", "--ignore-scripts", "--pack-destination", temp, "--json"], {
        cwd: corePackage,
        encoding: "utf8",
      }),
    );
    candidate = resolve(temp, packedCore.filename);
  }
  const packed = JSON.parse(
    execFileSync(
      "npm",
      [
        "pack",
        publishedCatalog
          ? "@tancommerce/create@0.1.0-alpha.2"
          : publishedCreator
            ? "@tancommerce/create@latest"
            : createPackage,
        "--ignore-scripts",
        "--json",
      ],
      {
        cwd: temp,
        encoding: "utf8",
      },
    ),
  );
  process.stdout.write(`Testing creator ${packed[0].name}@${packed[0].version}.\n`);
  if (publishedCatalog) {
    assert.equal(packed[0].name, "@tancommerce/create");
    assert.equal(packed[0].version, "0.1.0-alpha.2");
    assert.equal(packed[0].integrity, publishedCatalogCreatorIntegrity);
  }
  const entriesBeforeGeneration = readdirSync(temp).sort();
  run(
    "npm",
    [
      "exec",
      "--yes",
      `--package=${join(temp, packed[0].filename)}`,
      "--",
      "create-tancommerce",
      "shop",
      ...(registryCheckout ? ["--checkout"] : candidate ? ["--core-tarball", candidate] : []),
    ],
    temp,
  );
  if (registryCheckout) {
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    assert.equal(manifest.dependencies.tancommerce, "0.4.0", "Registry checkout template is stale");
  }
  if (publishedCatalog) {
    const entriesAfterGeneration = readdirSync(temp).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(
      entriesAfterGeneration,
      [...entriesBeforeGeneration, "shop"].sort((a, b) => a.localeCompare(b)),
    );
    const generatedManifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    assert.equal(generatedManifest.dependencies.tancommerce, "0.1.0-alpha.0");
    const dependencySpecs = Object.values({
      ...generatedManifest.dependencies,
      ...generatedManifest.devDependencies,
    });
    assert.ok(
      dependencySpecs.every((spec) => typeof spec === "string" && !spec.startsWith("workspace:")),
      "The published catalog manifest must not require workspace packages",
    );
    assert.ok(
      dependencySpecs.every((spec) => {
        if (!spec.startsWith("file:")) {
          return true;
        }
        const path = spec.slice("file:".length);
        return !path.startsWith("/") && !isAbsolute(path);
      }),
      "The published catalog manifest must not contain absolute local dependencies",
    );
    process.stdout.write(
      `Published catalog profile: @tancommerce/create@${packed[0].version}, tancommerce@${generatedManifest.dependencies.tancommerce}.\n`,
    );
  }
  assert.match(readFileSync(join(project, ".gitignore"), "utf8"), /\.tanstack-cms\//);
  if (process.argv.includes("--reuse-cms")) {
    const preparedCms = resolve(corePackage, "../../.tanstack-cms");
    const revision = readFileSync(join(preparedCms, "revision"), "utf8").trim();
    const preparation = readFileSync(join(corePackage, "scripts/prepare-cms.mjs"), "utf8");
    assert.ok(
      preparation.includes(`const commit = "${revision}";`),
      "Prepared CMS revision differs",
    );
    cpSync(preparedCms, join(project, ".tanstack-cms"), { recursive: true });
    process.stdout.write(
      `Reusing locally prepared CMS ${revision}; this is not a clean preparation test.\n`,
    );
  } else {
    run(process.execPath, ["scripts/prepare-cms.mjs"]);
  }
  const generatedDependencies = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
  for (const spec of Object.values({
    ...generatedDependencies.dependencies,
    ...generatedDependencies.devDependencies,
  })) {
    assert.ok(
      typeof spec === "string" && !spec.startsWith("workspace:"),
      "Generated projects must not depend on workspace packages",
    );
  }
  run("pnpm", ["install", "--no-frozen-lockfile"]);
  if (publishedCatalog) {
    const lockfile = readFileSync(join(project, "pnpm-lock.yaml"), "utf8");
    assert.doesNotMatch(
      lockfile,
      /workspace:/,
      "The published catalog lockfile must be standalone",
    );
    assert.doesNotMatch(
      lockfile,
      /(?:file|link):(?:\/|[A-Za-z]:[\\/])/,
      "The published catalog lockfile must not contain absolute local dependencies",
    );
    assert.ok(
      lockfile.includes(publishedCatalogCoreIntegrity),
      "The published catalog lockfile must identify the verified core registry integrity",
    );
    const cmsRevision = readFileSync(join(project, ".tanstack-cms/revision"), "utf8").trim();
    assert.equal(cmsRevision, "41e86d5baadbfb75f15354a5ce45a790b9bb54e6");
    publishedCatalogEvidence = {
      creatorVersion: "0.1.0-alpha.2",
      creatorIntegrity: packed[0].integrity,
      coreVersion: JSON.parse(
        readFileSync(join(project, "node_modules/tancommerce/package.json"), "utf8"),
      ).version,
      cmsRevision,
      nodeVersion: process.version,
      pnpmVersion: execFileSync("pnpm", ["--version"], {
        cwd: project,
        encoding: "utf8",
      }).trim(),
      lockfileSha256: digest(lockfile),
    };
  }
  if (transportParity) {
    assert.ok(candidate, "Transport parity verification requires the local candidate");
    run("pnpm", ["add", "--save-dev", "file:.tanstack-cms/client"]);
    cpSync(
      join(createPackage, "tests/fixtures/transport-parity.mjs"),
      join(project, "scripts/transport-parity.mjs"),
    );
  }
  if (guestRecovery) {
    assert.ok(candidate, "Guest recovery verification requires the local candidate");
    cpSync(
      join(createPackage, "tests/fixtures/recovery-host.mjs"),
      join(project, "scripts/recovery-host.mjs"),
    );
    const server = join(project, "src/cms.server.ts");
    writeFileSync(
      server,
      `${readFileSync(server, "utf8")}\nimport "../scripts/recovery-host.mjs";\n`,
    );
    const checkoutServer = join(project, "src/checkout-server.ts");
    const source = readFileSync(checkoutServer, "utf8");
    assert.ok(source.includes("dataDir: options.dataDir,"));
    writeFileSync(
      checkoutServer,
      source.replace(
        "dataDir: options.dataDir,",
        `dataDir: options.dataDir,\n    security: { allowedOrigins: ["${recoveryOrigin}"] },`,
      ),
    );
    writeFileSync(clock, "0");
    writeFileSync(mailFailure, "fail");
  }
  const expectedVersion = JSON.parse(readFileSync(join(project, "package.json"), "utf8"))
    .dependencies.tancommerce;
  const installedVersion = JSON.parse(
    readFileSync(join(project, "node_modules/tancommerce/package.json"), "utf8"),
  ).version;
  if (candidate && !registryCheckout) {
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
  if (abandonedCart) {
    const { optIntoCartReminders, verifyEmailedCartLinks } =
      await import("../tests/fixtures/abandoned-cart-browser.mjs");
    for (const file of ["abandoned-cart-host.mjs", "abandoned-cart-reprice.mjs"]) {
      cpSync(join(createPackage, "tests/fixtures", file), join(project, "scripts", file));
    }
    const server = join(project, "src/cms.server.ts");
    const originalServer = readFileSync(server, "utf8");
    writeFileSync(server, originalServer + '\nimport "../scripts/abandoned-cart-host.mjs";\n');
    const env = {
      TANCOMMERCE_SITE_ORIGIN: recoveryOrigin,
      TANCOMMERCE_DATA_DIR: join(temp, "abandoned-cart-store"),
      TANCOMMERCE_SMOKE_MAILBOX: mailbox,
    };
    const invoke = (command, args) => {
      const result = spawnSync(command, args, {
        cwd: project,
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
      if (result.error) {
        throw result.error;
      }
      process.stderr.write(result.stderr);
      assert.equal(result.status, 0, `${command} ${args.join(" ")} failed`);
      assert.doesNotMatch(result.stderr, dispatchError, `${args.join(" ")} CMS dispatch failed`);
      return result.stdout;
    };
    invoke("pnpm", ["run", "seed:demo"]);
    invoke("pnpm", ["run", "build"]);
    await withServer("start", optIntoCartReminders, env);
    const delivery = invoke("pnpm", ["run", "cart:send-reminders"]);
    assert.match(delivery, /"sent":2,"failed":0/);
    const repeat = invoke("pnpm", ["run", "cart:send-reminders"]);
    assert.match(repeat, /"sent":0,"failed":0/);
    invoke(process.execPath, ["scripts/abandoned-cart-reprice.mjs"]);
    await withServer("start", (origin) => verifyEmailedCartLinks(origin, mailbox), env);
    writeFileSync(server, originalServer);
    process.stdout.write(
      "Generated storefront abandoned cart passed: reminder command, browser opt-out, repricing, and single-use restore.\n",
    );
    return;
  }
  if (!candidate) {
    run("pnpm", ["run", "test"]);
  }
  if (candidate) {
    if (!publishedCreator && !guestRecovery) {
      await withServer(
        "dev:empty",
        async (origin, catalog) => {
          assert.doesNotMatch(catalog, /DEMO-MUG-SAND/);
          const example = await fetch(`${origin}/products/demo-stoneware-mug`);
          assert.equal(example.status, 404, "Empty start must not publish demo products");
        },
        { TANCOMMERCE_DATA_DIR: join(temp, "empty-catalog") },
      );
    }
    // Verify first-start initialization before adding private checkout fixtures.
    await withServer("dev", (_origin, catalog) => {
      for (const title of [
        "Stoneware Mug",
        "Ceramic Coffee Dripper",
        "Linen Kitchen Towel",
        "Amber Glass Carafe",
      ]) {
        assert.ok(catalog.includes(title), `Fresh starter is missing ${title}`);
      }
    });
    cpSync(
      join(createPackage, "tests/fixtures/privacy-seed.mjs"),
      join(project, "scripts/privacy-seed.mjs"),
    );
    run(process.execPath, ["scripts/privacy-seed.mjs"]);
    if (!registryCheckout) {
      cpSync(
        join(createPackage, "tests/fixtures/external-product-seed.mjs"),
        join(project, "scripts/external-product-seed.mjs"),
      );
      run(process.execPath, ["scripts/external-product-seed.mjs"]);
    }
  }

  await withServer("dev", async (origin, catalog) => {
    const requestOrigin = guestRecovery ? recoveryOrigin : origin;
    for (const title of [
      "Stoneware Mug",
      "Ceramic Coffee Dripper",
      "Linen Kitchen Towel",
      "Amber Glass Carafe",
    ]) {
      assert.ok(catalog.includes(title), `Fresh starter is missing ${title}`);
    }
    assert.match(catalog, /DEMO-MUG-SAND/);
    assert.match(catalog, /DEMO-MUG-SLATE/);
    assert.match(catalog, /\$24\.00/);
    assert.match(catalog, /In stock/);
    assert.match(catalog, /Out of stock/);
    if (!publishedCreator && !publishedCatalog) {
      const search = await fetch(`${origin}/?q=stoneware`);
      assert.equal(search.status, 200, "Catalog search must load");
      const searchHtml = await search.text();
      const shop = searchHtml.split('id="shop"')[1]?.split('class="shop-about"')[0];
      assert.ok(shop, "Search results must render the shop section");
      assert.match(shop, /Stoneware Mug/);
      assert.doesNotMatch(shop, /Linen Kitchen Towel/);
      const missingSearch = await fetch(`${origin}/?q=missing-product-xyz`);
      assert.match(await missingSearch.text(), /No products found/);
    }
    if (!candidate) {
      for (const image of [
        "demo-mug.png",
        "demo-dripper.png",
        "demo-towel.png",
        "demo-carafe.png",
      ]) {
        assert.ok(catalog.includes(`/${image}`), `Fresh starter is missing ${image}`);
        const response = await fetch(`${origin}/${image}`);
        assert.equal(response.status, 200, `${image} must be served`);
      }
      assert.match(catalog, /\/products\/demo-stoneware-mug/);
      const product = await fetch(`${origin}/products/demo-stoneware-mug`);
      assert.equal(product.status, 200, "The published product page must be available");
      assert.match(await product.text(), /Stoneware Mug/);
      const image = await fetch(`${origin}/demo-mug.png`);
      assert.match(image.headers.get("content-type") ?? "", /^image\/png/);
      const missing = await fetch(`${origin}/products/not-a-product`);
      assert.equal(missing.status, 404, "Unknown products must return 404");
    }
    let shoppers;
    let staleQuote;
    async function operation(name, cookie, input, method = "POST", mode) {
      const url = new URL(`/api/cms/v1/ops/${name}`, origin);
      const headers = { cookie, origin: requestOrigin, "content-type": "application/json" };
      if (mode) {
        headers["x-cms-read-mode"] = mode;
      }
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
      if (!publishedCreator) {
        const sorted = await fetch(`${origin}/?order=title-desc`);
        assert.equal(sorted.status, 200, "A catalog ordering request must load safely");
        const sortedShop = (await sorted.text())
          .split('id="shop"')[1]
          ?.split('class="shop-about"')[0];
        assert.ok(sortedShop, "Ordering results must render the shop section");
        assert.match(sortedShop, /Sort products/);
        assert.match(sortedShop, /Stoneware Mug/);
        assert.match(sortedShop, /Coffee Dripper/);
        assert.ok(
          sortedShop.indexOf("Stoneware Mug") < sortedShop.indexOf("Coffee Dripper"),
          "Descending order must be reflected in the catalog",
        );
        const beyond = await fetch(`${origin}/?page=2`);
        const beyondShop = (await beyond.text())
          .split('id="shop"')[1]
          ?.split('class="shop-about"')[0];
        assert.ok(beyondShop, "Out-of-range results must render the shop section");
        assert.match(beyondShop, /No products on this page/);
        assert.match(beyondShop, /First page/);
      }
      const unknownCategory = await fetch(`${origin}/?category=missing-category-xyz`);
      assert.equal(unknownCategory.status, 200, "An unknown category must load safely");
      const categoryShop = (await unknownCategory.text())
        .split('id="shop"')[1]
        ?.split('class="shop-about"')[0];
      assert.ok(categoryShop, "Category results must render the shop section");
      assert.match(categoryShop, /No products found/);
      assert.doesNotMatch(categoryShop, /Stoneware Mug/);
      if (!publishedCreator) {
        const unknownTag = await fetch(`${origin}/?tag=missing-tag-xyz`);
        assert.equal(unknownTag.status, 200, "An unknown tag must load safely");
        const tagShop = (await unknownTag.text())
          .split('id="shop"')[1]
          ?.split('class="shop-about"')[0];
        assert.ok(tagShop, "Tag results must render the shop section");
        assert.match(tagShop, /No products found/);
        assert.match(tagShop, /Unavailable tag/);
        assert.doesNotMatch(tagShop, /Stoneware Mug/);
      }
      if (!registryCheckout && !publishedCreator) {
        const searchExternal = await fetch(`${origin}/?q=External%20Product%20Probe`);
        assert.equal(searchExternal.status, 200, "External product search must load");
        const externalShop = (await searchExternal.text())
          .split('id="shop"')[1]
          ?.split('class="shop-about"')[0];
        assert.ok(externalShop, "External product results must render");
        assert.match(externalShop, /External Product Probe/);
        assert.match(externalShop, /https:\/\/seller\.example\/item/);
        assert.match(externalShop, /Buy elsewhere/);
        assert.match(externalShop, /\$12\.50/);
        assert.doesNotMatch(externalShop, /Add to cart/i);
        const externalDetail = await fetch(`${origin}/products/external-product-probe`);
        assert.equal(externalDetail.status, 200, "External product detail must load");
        const externalHtml = await externalDetail.text();
        assert.match(externalHtml, /https:\/\/seller\.example\/item/);
        assert.match(externalHtml, /Buy elsewhere/);
        assert.doesNotMatch(externalHtml, /Add to cart/i);
      }
      const detail = await fetch(`${origin}/products/demo-stoneware-mug`);
      assert.equal(detail.status, 200, "The generated product detail route must be available");
      assert.match(await detail.text(), /Stoneware Mug/);
      const image = await fetch(`${origin}/demo-mug.png`);
      assert.equal(image.status, 200, "The generated demo product image must be available");
      assert.match(image.headers.get("content-type") ?? "", /^image\/png/);
      const checkout = await fetch(`${origin}/checkout`);
      assert.equal(checkout.status, 200, "The generated checkout route must be available");
      shoppers = await Promise.all(
        [0, 1].map(async () => {
          const response = await fetch(`${origin}/checkout/cart`, {
            method: "POST",
            headers: { origin: requestOrigin },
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

      if (transportParity) {
        const { verifyTransportParity } = await import(
          pathToFileURL(join(project, "scripts/transport-parity.mjs")).href
        );
        await verifyTransportParity(
          origin,
          `${shoppers[0]}; cms_mock_role=unauthenticated`,
          "cms_mock_role=unauthenticated",
          "demo-stoneware-mug-sand",
        );
        // Restoring the cart still changes its revision, so review it again.
        const refreshed = await operation("tancommerceGetCheckoutQuote", shoppers[0], {}, "GET");
        staleQuote = (await refreshed.json()).result.version;
      }

      const guest = "cms_mock_role=unauthenticated";
      const owner = `${shoppers[0]}; ${guest}`;
      const other = `${shoppers[1]}; cms_mock_role=customer`;
      const staff = "cms_mock_role=admin";
      if (candidate && !registryCheckout && !publishedCreator) {
        const stockSlate = await operation("save", staff, {
          collection: "product_variant",
          id: "demo-stoneware-mug-slate",
          doc: { inventory: 1, trackInventory: true, published: true },
          publish: true,
        });
        assert.equal(stockSlate.status, 200, "Staff can make the second variant available");
        const addSlateBeforePolicy = await operation("tancommerceSetCartItem", owner, {
          variantId: "demo-stoneware-mug-slate",
          quantity: 1,
        });
        assert.equal(addSlateBeforePolicy.status, 200);
        const beforePolicy = await operation("tancommerceGetCheckoutQuote", owner, {}, "GET");
        assert.equal(beforePolicy.status, 200);
        const beforePolicyQuote = (await beforePolicy.json()).result.version;

        const enableSoldIndividually = await operation("save", staff, {
          collection: "product",
          id: "demo-stoneware-mug",
          doc: { soldIndividually: true, published: true },
          publish: true,
        });
        assert.equal(
          enableSoldIndividually.status,
          200,
          "Staff can save the private purchase rule",
        );
        const publicProduct = await operation(
          "get",
          guest,
          { collection: "product", id: "demo-stoneware-mug" },
          "GET",
          "live",
        );
        assert.equal(publicProduct.status, 200);
        assert.doesNotMatch(
          JSON.stringify(await publicProduct.json()),
          /soldIndividually/,
          "Public product reads must omit the private purchase rule",
        );
        const quoteAfterPolicy = await operation("tancommerceGetCheckoutQuote", owner, {}, "GET");
        assert.equal(quoteAfterPolicy.status, 409, "A saved multi-variant cart must be rechecked");
        assert.equal((await quoteAfterPolicy.json()).error.details.reason, "SOLD_INDIVIDUALLY");
        const confirmationAfterPolicy = await operation("tancommerceConfirmCheckout", owner, {
          quoteVersion: beforePolicyQuote,
          requestId: randomUUID(),
        });
        assert.equal(confirmationAfterPolicy.status, 409);
        assert.equal(
          (await confirmationAfterPolicy.json()).error.details.reason,
          "SOLD_INDIVIDUALLY",
        );
        const duplicateVariant = await operation("tancommerceSetCartItem", owner, {
          variantId: "demo-stoneware-mug-slate",
          quantity: 1,
        });
        assert.equal(duplicateVariant.status, 409);
        assert.equal((await duplicateVariant.json()).error.details.reason, "SOLD_INDIVIDUALLY");
        const removeSlate = await operation("tancommerceSetCartItem", owner, {
          variantId: "demo-stoneware-mug-slate",
          quantity: 0,
        });
        assert.equal(removeSlate.status, 200, "A shopper can remove the conflicting cart line");
        const disableSoldIndividually = await operation("save", staff, {
          collection: "product",
          id: "demo-stoneware-mug",
          doc: { soldIndividually: false, published: true },
          publish: true,
        });
        assert.equal(disableSoldIndividually.status, 200);
        const resetSlate = await operation("save", staff, {
          collection: "product_variant",
          id: "demo-stoneware-mug-slate",
          doc: {
            inventory: 0,
            trackInventory: false,
            stockStatus: "out_of_stock",
            published: true,
          },
          publish: true,
        });
        assert.equal(resetSlate.status, 200);

        const productLowStockAmount = await operation("save", staff, {
          collection: "product",
          id: "demo-stoneware-mug",
          doc: {
            lowStockAmountOverride: { enabled: true, amount: 5 },
            published: true,
          },
          publish: true,
        });
        assert.equal(productLowStockAmount.status, 200, "Staff can set a product alert threshold");
        const variantLowStockAmount = await operation("save", staff, {
          collection: "product_variant",
          id: "demo-stoneware-mug-sand",
          doc: {
            lowStockAmountOverrideEnabled: true,
            lowStockAmount: 3,
            published: true,
          },
          publish: true,
        });
        assert.equal(variantLowStockAmount.status, 200, "Staff can override a variant threshold");
        for (const [collection, id] of [
          ["product", "demo-stoneware-mug"],
          ["product_variant", "demo-stoneware-mug-sand"],
        ]) {
          const publicRead = await operation("get", guest, { collection, id }, "GET", "live");
          assert.equal(publicRead.status, 200);
          assert.doesNotMatch(
            JSON.stringify(await publicRead.json()),
            /lowStockAmount/,
            "Public catalog reads must omit merchant alert thresholds",
          );
        }
        const resetVariantLowStockAmount = await operation("save", staff, {
          collection: "product_variant",
          id: "demo-stoneware-mug-sand",
          doc: {
            lowStockAmountOverrideEnabled: false,
            lowStockAmount: 0,
            published: true,
          },
          publish: true,
        });
        assert.equal(resetVariantLowStockAmount.status, 200);
        const resetProductLowStockAmount = await operation("save", staff, {
          collection: "product",
          id: "demo-stoneware-mug",
          doc: {
            lowStockAmountOverride: { enabled: false, amount: 0 },
            published: true,
          },
          publish: true,
        });
        assert.equal(resetProductLowStockAmount.status, 200);
      }
      const anonymousCart = await operation("tancommerceGetCart", guest, {}, "GET");
      assert.equal(anonymousCart.status, 401);
      const ownedCart = await operation("tancommerceGetCart", owner, {}, "GET");
      assert.equal(ownedCart.status, 200);
      assert.equal((await ownedCart.json()).result.items[0].quantity, 1);
      const changeOther = await operation("tancommerceSetCartItem", other, {
        variantId: "demo-stoneware-mug-sand",
        quantity: 2,
      });
      assert.equal(changeOther.status, 200);
      const ownerAfter = await operation("tancommerceGetCart", owner, {}, "GET");
      assert.equal((await ownerAfter.json()).result.items[0].quantity, 1);
      const resetOther = await operation("tancommerceSetCartItem", other, {
        variantId: "demo-stoneware-mug-sand",
        quantity: 1,
      });
      assert.equal(resetOther.status, 200);

      for (const cookie of [guest, owner, other]) {
        for (const collection of ["cart", "order"]) {
          const id = `privacy-${collection}-probe`;
          const read = await operation("get", cookie, { collection, id }, "GET", "edit");
          assert.equal(read.status, 200);
          assert.equal((await read.json()).result, null, `${collection} get must stay private`);
          const list = await operation("list", cookie, { collection }, "GET", "edit");
          assert.equal(list.status, 200);
          const listed = (await list.json()).result;
          assert.deepEqual(listed.items, [], `${collection} list must stay private`);
          assert.equal(listed.total, 0);
          const write = await operation("save", cookie, {
            collection,
            id,
            doc: { published: true },
            publish: true,
          });
          assert.ok([401, 403].includes(write.status), `${collection} writes must be denied`);
        }
        const denied = await operation(
          "tancommerceListCheckoutRecovery",
          cookie,
          { kind: "fulfillment" },
          "GET",
        );
        assert.ok([401, 403].includes(denied.status), "Non-staff recovery access must be denied");
      }
      const staffRecovery = await operation(
        "tancommerceListCheckoutRecovery",
        staff,
        { kind: "fulfillment" },
        "GET",
      );
      assert.equal(staffRecovery.status, 200);
      const staffItems = (await staffRecovery.json()).result.items;
      assert.ok(staffItems.some((item) => item.orderId === "privacy-order-probe"));
      const staffCart = await operation(
        "get",
        staff,
        { collection: "cart", id: "privacy-cart-probe" },
        "GET",
        "edit",
      );
      assert.equal(
        (await staffCart.json()).result,
        null,
        "Private carts stay hidden from CMS staff",
      );
      const staffCartList = await operation("list", staff, { collection: "cart" }, "GET", "edit");
      assert.deepEqual((await staffCartList.json()).result.items, []);
      const staffOrder = await operation(
        "get",
        staff,
        { collection: "order", id: "privacy-order-probe" },
        "GET",
        "edit",
      );
      assert.equal(staffOrder.status, 200);
      assert.equal(
        (await staffOrder.json()).result,
        null,
        "Private orders stay hidden from generic CMS reads",
      );
      const staffOrderList = await operation("list", staff, { collection: "order" }, "GET", "edit");
      assert.deepEqual(
        (await staffOrderList.json()).result.items,
        [],
        "Private orders stay hidden from generic CMS lists",
      );
      const editorRecovery = await operation(
        "tancommerceListCheckoutRecovery",
        "cms_mock_role=editor",
        { kind: "fulfillment" },
        "GET",
      );
      assert.equal(editorRecovery.status, 403, "Unapproved staff recovery access must be denied");
      for (const collection of ["cart", "order"]) {
        const write = await operation("save", staff, {
          collection,
          id: `privacy-${collection}-probe`,
          doc: { published: true },
          publish: true,
        });
        assert.equal(write.status, 403, "Generic staff writes to commerce records must be denied");
      }
    }
    const admin = await fetch(`${origin}/admin/content`);
    assert.equal(admin.status, 200, await admin.text());

    const guideName = "Recovery guide.txt";
    const guideContents = "Private generated storefront recovery guide.";
    let guide;
    if (guestRecovery) {
      const files = new FormData();
      files.set("file", new Blob([guideContents], { type: "text/plain" }), guideName);
      const uploaded = await fetch(`${origin}/api/private-download-files`, {
        method: "POST",
        headers: { origin: requestOrigin, cookie: "cms_mock_role=admin" },
        body: files,
      });
      assert.equal(uploaded.status, 201, "Staff can upload a private checkout file");
      guide = await uploaded.json();
      assert.equal(guide.name, guideName);
    }

    const save = await fetch(`${origin}/api/cms/v1/ops/save`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: requestOrigin },
      body: JSON.stringify({
        collection: "product_variant",
        id: "demo-stoneware-mug-sand",
        doc: candidate
          ? {
              priceCents: 2900,
              published: true,
              inventory: 1,
              trackInventory: true,
              ...(guide ? { downloadFiles: [guide], downloadLimit: 1 } : null),
            }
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
      const winnerCookie = `${shoppers[winner]}; cms_mock_role=unauthenticated`;
      const ownedStatus = await operation(
        "tancommerceGetCheckoutStatus",
        winnerCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(ownedStatus.status, 200, "The owning shopper can read checkout status");
      const loserCookie = `${shoppers[1 - winner]}; cms_mock_role=customer`;
      const deniedStatus = await operation(
        "tancommerceGetCheckoutStatus",
        loserCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(deniedStatus.status, 404, "Another shopper cannot access checkout status");
      const anonymousStatus = await operation(
        "tancommerceGetCheckoutStatus",
        "cms_mock_role=unauthenticated",
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(anonymousStatus.status, 401);
      const start = async () => {
        const response = await operation("tancommerceStartCheckout", shoppers[winner], {
          checkoutId: confirmed.result.id,
          customerEmail: shopperEmail,
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        return body.result;
      };
      const firstSession = await start();
      const retriedSession = await start();
      assert.deepEqual(retriedSession, firstSession, "Checkout retries must reuse the session");
      if (latePayment) {
        const stockAdjustment = await operation("save", "cms_mock_role=admin", {
          collection: "product_variant",
          id: "demo-stoneware-mug-sand",
          doc: { inventory: 0, published: true },
          publish: true,
        });
        assert.equal(stockAdjustment.status, 200, "Staff can adjust stock before payment settles");
      }
      const payload = JSON.stringify({
        id: "evt_generatedsettlement",
        type: "checkout.session.completed",
        livemode: false,
        data: {
          object: {
            object: "checkout.session",
            id: "cs_test_generatedfixture",
            mode: "payment",
            metadata: { checkoutAttemptId: confirmed.result.id },
            payment_status: "paid",
            payment_intent: "pi_generatedfixture",
            amount_total: 2900,
            currency: "usd",
          },
        },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", "whsec_generated_fixture")
        .update(`${timestamp}.${payload}`)
        .digest("hex");
      const invalid = await fetch(`${origin}/api/stripe/webhook`, {
        method: "POST",
        headers: { "stripe-signature": `t=${timestamp},v1=${"0".repeat(64)}` },
        body: payload,
      });
      assert.equal(invalid.status, 400, "An invalid webhook signature must be rejected");
      const stillPending = await operation(
        "tancommerceGetCheckoutStatus",
        winnerCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal((await stillPending.json()).result.paymentStatus, "pending");
      const deliver = () =>
        fetch(`${origin}/api/stripe/webhook`, {
          method: "POST",
          headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
          body: payload,
        });
      const interrupted = await deliver();
      assert.equal(interrupted.status, 503, "An interrupted settlement must remain retryable");
      const afterInterruption = await operation(
        "tancommerceGetCheckoutStatus",
        winnerCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal((await afterInterruption.json()).result.paymentStatus, "pending");
      const deliveries = await Promise.all([deliver(), deliver()]);
      assert.deepEqual(
        deliveries.map((response) => response.status),
        [204, 204],
        "Concurrent valid deliveries must converge",
      );
      assert.equal((await deliver()).status, 204, "A later replay must remain successful");
      const paid = await operation(
        "tancommerceGetCheckoutStatus",
        winnerCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(paid.status, 200);
      const paidResult = (await paid.json()).result;
      assert.equal(paidResult.paymentStatus, "paid");
      assert.equal(paidResult.fulfillmentStatus, latePayment ? "exception" : "ready");
      const staleEvent = JSON.parse(payload);
      staleEvent.id = "evt_generatedstalefailure";
      staleEvent.type = "checkout.session.async_payment_failed";
      staleEvent.data.object.payment_status = "unpaid";
      const stalePayload = JSON.stringify(staleEvent);
      const staleSignature = createHmac("sha256", "whsec_generated_fixture")
        .update(`${timestamp}.${stalePayload}`)
        .digest("hex");
      const staleDelivery = await fetch(`${origin}/api/stripe/webhook`, {
        method: "POST",
        headers: { "stripe-signature": `t=${timestamp},v1=${staleSignature}` },
        body: stalePayload,
      });
      assert.equal(staleDelivery.status, 204, "An out-of-order failure must be acknowledged");
      const afterStale = await operation(
        "tancommerceGetCheckoutStatus",
        winnerCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.deepEqual(
        (await afterStale.json()).result,
        paidResult,
        "Paid status must not regress",
      );
      if (latePayment) {
        const recovery = await operation(
          "tancommerceListCheckoutRecovery",
          "cms_mock_role=admin",
          { kind: "fulfillment" },
          "GET",
        );
        assert.equal(recovery.status, 200);
        assert.ok(
          (await recovery.json()).result.items.some(
            (item) =>
              item.orderId === confirmed.result.id && item.fulfillmentStatus === "exception",
          ),
          "Staff must see the unfulfillable paid order",
        );
      }
      const otherPaid = await operation(
        "tancommerceGetCheckoutStatus",
        loserCookie,
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(otherPaid.status, 404);
      const anonymousPaid = await operation(
        "tancommerceGetCheckoutStatus",
        "cms_mock_role=unauthenticated",
        { checkoutId: confirmed.result.id },
        "GET",
      );
      assert.equal(anonymousPaid.status, 401);
      const inventoryAfter = await operation(
        "get",
        "cms_mock_role=admin",
        { collection: "product_variant", id: "demo-stoneware-mug-sand" },
        "GET",
        "edit",
      );
      assert.equal((await inventoryAfter.json()).result.doc.inventory, 0);
      if (guestRecovery) {
        async function recoveryPost(path, input) {
          return fetch(`${origin}/checkout/recovery/${path}`, {
            method: "POST",
            headers: { origin: requestOrigin, "content-type": "application/json" },
            body: JSON.stringify(input),
            redirect: "manual",
          });
        }
        async function mailEntries(predicate) {
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const entries = existsSync(mailbox)
              ? readFileSync(mailbox, "utf8")
                  .trim()
                  .split("\n")
                  .filter(Boolean)
                  .map((line) => JSON.parse(line))
              : [];
            if (predicate(entries)) {
              return entries;
            }
            await delay(100);
          }
          throw new Error("The expected captured recovery email did not arrive");
        }
        const requests = await Promise.all([
          recoveryPost("request", {
            orderReference: confirmed.result.id,
            email: shopperEmail,
          }),
          recoveryPost("request", {
            orderReference: confirmed.result.id,
            email: "wrong@example.test",
          }),
          recoveryPost("request", {
            orderReference: "missing-order",
            email: shopperEmail,
          }),
        ]);
        assert.deepEqual(
          requests.map((response) => response.status),
          [202, 202, 202],
        );
        assert.equal(
          new Set(await Promise.all(requests.map((response) => response.text()))).size,
          1,
        );
        await mailEntries((entries) => entries.some((entry) => entry.failing));
        rmSync(mailFailure);
        writeFileSync(clock, "60000");
        const sent = await mailEntries((entries) => entries.some((entry) => !entry.failing));
        const delivered = sent.filter((entry) => !entry.failing);
        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].to, shopperEmail);
        if (liveMail) {
          const deadline = Date.now() + 120_000;
          process.stdout.write(
            "Waiting for the controlled inbox to receive the recovery message.\n",
          );
          while (!existsSync(process.env.TANCOMMERCE_SMOKE_INBOX_PROOF) && Date.now() < deadline) {
            await delay(250);
          }
          assert.ok(
            existsSync(process.env.TANCOMMERCE_SMOKE_INBOX_PROOF),
            "Recovery email was not confirmed in the controlled inbox",
          );
          assert.ok(
            readFileSync(process.env.TANCOMMERCE_SMOKE_INBOX_PROOF, "utf8").trim() ===
              delivered[0].text.trim(),
            "Received email must match the recovery message",
          );
        }
        if (tlsRecovery) {
          const link = delivered[0].text.match(/https:\/\/\S+/)?.[0];
          assert.ok(link, "Recovery email must contain an HTTPS link");
          assert.equal(new URL(link).origin, origin);
          assert.equal((await fetch(link)).status, 200, "Recovery link must load over TLS");
        }
        const token = delivered[0].text.match(/#([A-Za-z0-9_-]{43})/)?.[1];
        assert.ok(token, "The captured mail must contain the scoped recovery token");
        const claims = await Promise.all([
          recoveryPost("redeem", { token }),
          recoveryPost("redeem", { token }),
        ]);
        const successes = claims.filter((response) => response.status === 303);
        assert.equal(successes.length, 1, "A recovery link must be single-use under concurrency");
        const grant = successes[0].headers.get("set-cookie");
        assert.match(grant, /Secure/);
        assert.match(grant, /HttpOnly/);
        const order = await fetch(`${origin}/checkout/recovery/order?orderReference=other`, {
          headers: { cookie: grant.split(";")[0] },
        });
        assert.equal(order.status, 200);
        const recoveredPage = await order.text();
        assert.ok(recoveredPage.includes(confirmed.result.id));
        assert.ok(!recoveredPage.includes("privacy-order-probe"));
        assert.ok(guide, "Recovery checkout must purchase a private guide");
        assert.ok(
          !recoveredPage.includes(guide.assetId),
          "Recovery HTML must omit private asset IDs",
        );
        const downloadPath = recoveredPage.match(
          /href="(\/checkout\/recovery\/download\/download-[a-f0-9]{64})"/,
        )?.[1];
        assert.ok(downloadPath, "The recovered order renders its download link");
        assert.equal(
          (await fetch(origin + downloadPath)).status,
          404,
          "A copied link needs its recovery cookie",
        );
        const recoveryHeaders = { cookie: grant.split(";")[0] };
        const download = await fetch(origin + downloadPath, { headers: recoveryHeaders });
        assert.equal(download.status, 200);
        assert.match(
          download.headers.get("content-disposition"),
          /attachment; filename="Recovery guide.txt"/,
        );
        assert.match(download.headers.get("cache-control"), /private, no-store/);
        assert.equal(await download.text(), guideContents);
        assert.equal(
          (await fetch(origin + downloadPath, { headers: recoveryHeaders })).status,
          404,
        );
        const exhausted = await fetch(`${origin}/checkout/recovery/order`, {
          headers: recoveryHeaders,
        });
        const exhaustedPage = await exhausted.text();
        assert.match(exhaustedPage, /Recovery guide.txt.*is unavailable/);
        assert.ok(!exhaustedPage.includes(downloadPath));
        // The grant was issued after advancing the clock by one minute; move
        // past its 30-minute lifetime instead of testing the boundary instant.
        writeFileSync(clock, String(32 * 60_000));
        const expiredGrant = await fetch(`${origin}/checkout/recovery/order`, {
          headers: { cookie: grant.split(";")[0] },
        });
        assert.equal(expiredGrant.status, 200);
        const expiredPage = await expiredGrant.text();
        assert.ok(expiredPage.includes("No order available"));
        assert.ok(!expiredPage.includes(confirmed.result.id));
        const newRequest = await recoveryPost("request", {
          orderReference: confirmed.result.id,
          email: shopperEmail,
        });
        assert.equal(newRequest.status, 202);
        const secondMail = await mailEntries(
          (entries) => entries.filter((entry) => !entry.failing).length >= 2,
        );
        const secondToken = secondMail
          .filter((entry) => !entry.failing)
          .at(-1)
          .text.match(/#([A-Za-z0-9_-]{43})/)?.[1];
        assert.ok(secondToken);
        writeFileSync(clock, String(48 * 60_000));
        assert.equal((await recoveryPost("redeem", { token: secondToken })).status, 400);
      }
    }
    const updated = await (await fetch(origin)).text();
    assert.ok(updated.includes("$29.00"), "The storefront did not show the published price.");
  });

  run("pnpm", ["run", "seed:demo"]);
  run("pnpm", ["run", "build"]);
  if (!guestRecovery) {
    await withServer("start", (_origin, catalog) => {
      assert.match(catalog, /DEMO-MUG-SAND/);
      assert.match(catalog, /Ceramic Coffee Dripper/);
      assert.match(catalog, /Linen Kitchen Towel/);
      assert.match(catalog, /Amber Glass Carafe/);
      assert.match(catalog, /\$29\.00/);
      assert.doesNotMatch(catalog, /\$24\.00/);
    });
    if (candidate && process.argv.includes("--missing-config")) {
      await withServer(
        "start",
        async (origin) => {
          const response = await fetch(`${origin}/checkout/cart`, {
            method: "POST",
            headers: { origin },
            body: new URLSearchParams({ variantId: "demo-stoneware-mug-sand" }),
            redirect: "manual",
          });
          assert.equal(response.status, 503);
          assert.equal(await response.text(), "Shopper sessions are unavailable.");
        },
        { TANCOMMERCE_SHOPPER_SECRET: "" },
      );
    }
  }
  if (candidate) {
    cpSync(
      join(createPackage, "tests/fixtures/no-secret-probe.mjs"),
      join(project, "scripts/no-secret-probe.mjs"),
    );
    run(process.execPath, ["scripts/no-secret-probe.mjs"]);
  }
  process.stdout.write(
    `Standalone starter passed with ${registryCheckout ? "registry checkout" : candidate ? "local candidate" : "published"} tancommerce@${installedVersion}.\n`,
  );
  if (publishedCatalogEvidence) {
    process.stdout.write(
      `Published catalog evidence: ${JSON.stringify(publishedCatalogEvidence)}\n`,
    );
  }
}

try {
  await smoke();
} finally {
  rmSync(temp, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { createStoreSetupClient, storeSetupOrigin } from "../scripts/store-setup-cli.mjs";

const execute = promisify(execFile);

it("rejects unsafe origins and mismatched preview receipts before making a request", async () => {
  for (const origin of [
    "http://example.com",
    "https://user:pass@example.com",
    "https://example.com/path",
    "https://example.com/?x=1",
  ]) {
    assert.throws(() => storeSetupOrigin(origin));
  }
  assert.equal(storeSetupOrigin("http://127.0.0.1:3210"), "http://127.0.0.1:3210");
  assert.throws(() =>
    createStoreSetupClient({ origin: "https://example.com", cookie: "bad\r\nheader" }),
  );
  let calls = 0;
  const client = createStoreSetupClient({
    origin: "https://example.com",
    cookie: "staff=yes",
    request: async () => {
      calls++;
      throw new Error("unexpected request");
    },
  });
  const bundle = { formatVersion: 1, settings: { profile: { name: "Shop" } } };
  await expect(
    client.apply(bundle, {
      formatVersion: 1,
      origin: "https://other.example",
      bundleHash: "a".repeat(64),
      targetRevision: "b".repeat(64),
      previewToken: "c".repeat(64),
      changed: [],
    }),
  ).rejects.toThrow("does not match");
  assert.equal(calls, 0);
});

it("exports, previews and applies through an authenticated CMS host without leaking settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tancommerce-setup-cli-"));
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks = [];
      for await (const chunk of incoming) {
        chunks.push(chunk);
      }
      const response = await createCmsApiHandler()(
        new Request(`http://${incoming.headers.host}${incoming.url}`, {
          method: incoming.method,
          headers: incoming.headers,
          ...(incoming.method === "POST" ? { body: Buffer.concat(chunks) } : null),
        }),
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => {
      outgoing.writeHead(500).end();
    });
  });
  try {
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir: directory,
      storage: createPgliteStorage,
      events: { dispatch: "manual" },
      auth: {
        getUser: ({ request }) =>
          request.headers.get("cookie") === "staff=yes"
            ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
            : null,
      },
      plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
    });
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const bundlePath = join(directory, "bundle.json");
    const receiptPath = join(directory, "receipt.json");
    const env = {
      ...process.env,
      TANCOMMERCE_CMS_ORIGIN: origin,
      TANCOMMERCE_CMS_COOKIE: "staff=yes",
    };
    const run = (...args) =>
      execute(
        process.execPath,
        [
          process.env.TANCOMMERCE_TEST_PACKED_CLI ??
            new URL("../scripts/cli.mjs", import.meta.url).pathname,
          ...args,
        ],
        { env },
      );
    const cli = (...args) => run("store-setup", ...args);
    const exported = await cli("export", bundlePath);
    assert.doesNotMatch(exported.stdout, /staff=yes/);
    assert.equal((await stat(bundlePath)).mode & 0o777, 0o600);
    const bundle = JSON.parse(await readFile(bundlePath, "utf8"));
    bundle.settings.profile.name = "CLI test shop";
    await writeFile(bundlePath, JSON.stringify(bundle));
    await cli("preview", bundlePath, receiptPath);
    assert.equal((await stat(receiptPath)).mode & 0o777, 0o600);
    await expect(cli("apply", bundlePath, receiptPath)).rejects.toThrow();
    bundle.settings.profile.name = "Unreviewed change";
    await writeFile(bundlePath, JSON.stringify(bundle));
    await expect(cli("apply", bundlePath, receiptPath, "--confirm")).rejects.toThrow();
    bundle.settings.profile.name = "CLI test shop";
    await writeFile(bundlePath, JSON.stringify(bundle));
    const applied = await cli("apply", bundlePath, receiptPath, "--confirm");
    assert.match(applied.stdout, /profile/);
    await expect(cli("apply", bundlePath, receiptPath, "--confirm")).rejects.toThrow();
    const client = createStoreSetupClient({ origin, cookie: "staff=yes" });
    assert.equal((await client.export()).settings.profile.name, "CLI test shop");
    const denied = createStoreSetupClient({ origin, cookie: "staff=no" });
    await expect(denied.export()).rejects.toThrow("HTTP 403");
    await expect(cli("export", bundlePath)).rejects.toThrow();

    await commitDocument("shipping_class", "source-class", {
      name: "Heavy",
      slug: "heavy",
      published: false,
    });
    await commitDocument("shipping_class", "target-class", {
      name: "Target heavy",
      slug: "target-heavy",
      published: false,
    });
    await commitDocument("shipping_zone", "us", {
      name: "United States",
      order: 0,
      locations: [{ type: "country", countryCode: "US" }],
      postcodes: [],
      published: false,
    });
    await commitDocument("shipping_method", "flat", {
      zone: "us",
      enabled: true,
      published: false,
      name: "Flat",
      type: "flat",
      flatRateAmountMinor: 500,
      flatRateCurrency: "USD",
      flatRateClassCosts: [{ shippingClassId: "source-class", amountMinor: 100 }],
    });
    const shippingBundle = join(directory, "shipping.json");
    const mappings = join(directory, "mappings.json");
    const shippingReceipt = join(directory, "shipping-preview.json");
    const mapping = [{ sourceId: "source-class", targetId: "target-class" }];
    await writeFile(mappings, JSON.stringify(mapping));
    const shipping = (...args) => run("shipping-setup", ...args);
    await shipping("export", "source-shop", shippingBundle);
    await shipping("preview", shippingBundle, mappings, shippingReceipt);
    await expect(shipping("apply", shippingBundle, mappings, shippingReceipt)).rejects.toThrow();
    await writeFile(mappings, JSON.stringify([]));
    await expect(
      shipping("apply", shippingBundle, mappings, shippingReceipt, "--confirm"),
    ).rejects.toThrow();
    await writeFile(mappings, JSON.stringify(mapping));
    assert.match(
      (await shipping("apply", shippingBundle, mappings, shippingReceipt, "--confirm")).stdout,
      /Created: 2/,
    );
    assert.match(
      (await shipping("apply", shippingBundle, mappings, shippingReceipt, "--confirm")).stdout,
      /Created: 0/,
    );
    await expect(
      createStoreSetupClient({ origin, cookie: "staff=no" }).shipping.export("source-shop"),
    ).rejects.toThrow("HTTP 403");

    const taxClasses = join(directory, "tax-classes.json");
    const taxClassReceipt = join(directory, "tax-classes-preview.json");
    await writeFile(
      taxClasses,
      JSON.stringify({
        formatVersion: 1,
        classes: [{ name: "Reduced", slug: "reduced", order: 2 }],
      }),
    );
    await run("tax-classes", "preview", taxClasses, taxClassReceipt);
    await expect(run("tax-classes", "apply", taxClasses, taxClassReceipt)).rejects.toThrow();
    assert.match(
      (await run("tax-classes", "apply", taxClasses, taxClassReceipt, "--confirm")).stdout,
      /Created: 1/,
    );
    assert.match(
      (await run("tax-classes", "apply", taxClasses, taxClassReceipt, "--confirm")).stdout,
      /Created: 0/,
    );
    await run("tax-classes", "export", join(directory, "tax-classes-export.json"));

    const coupon = join(directory, "coupon.json");
    const couponReceipt = join(directory, "coupon-preview.json");
    await run("coupon-setup", "export", coupon);
    const policy = JSON.parse(await readFile(coupon, "utf8"));
    policy.couponEnabled = false;
    policy.couponCalculation = "sequential";
    await writeFile(coupon, JSON.stringify(policy));
    await run("coupon-setup", "preview", coupon, couponReceipt);
    const changedPolicy = { ...policy, couponCalculation: "independent" };
    await writeFile(coupon, JSON.stringify(changedPolicy));
    await expect(
      run("coupon-setup", "apply", coupon, couponReceipt, "--confirm"),
    ).rejects.toThrow();
    await writeFile(coupon, JSON.stringify(policy));
    const noStaff = createStoreSetupClient({ origin, cookie: "staff=no" });
    await expect(noStaff.requestOperation("tancommerceGetCouponSetupBlueprint")).rejects.toThrow(
      "HTTP 403",
    );
    await expect(noStaff.requestOperation("tancommerceExportTaxClasses")).rejects.toThrow(
      "HTTP 403",
    );
    await expect(noStaff.requestOperation("tancommerceExportTaxRates")).rejects.toThrow("HTTP 401");
    await run("coupon-setup", "apply", coupon, couponReceipt, "--confirm");
    await expect(
      run("coupon-setup", "apply", coupon, couponReceipt, "--confirm"),
    ).rejects.toThrow();

    const rates = join(directory, "rates.csv");
    const ratesReceipt = join(directory, "rates-preview.json");
    await writeFile(
      rates,
      "Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class\nUS,CA,*,*,8.25,Reduced,1,0,1,reduced\n",
    );
    await run("tax-rates", "preview", rates, ratesReceipt);
    assert.match(
      (await run("tax-rates", "apply", rates, ratesReceipt, "--confirm")).stdout,
      /Created: 1/,
    );
    assert.match(
      (await run("tax-rates", "apply", rates, ratesReceipt, "--confirm")).stdout,
      /Created: 0/,
    );
    await run("tax-rates", "export", join(directory, "rates-export.csv"));
    await writeFile(rates, "invalid");
    await expect(
      run("tax-rates", "preview", rates, join(directory, "invalid-preview.json")),
    ).rejects.toThrow();
    await expect(run("tax-rates", "apply", rates, ratesReceipt, "--confirm")).rejects.toThrow();
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await closeStore();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

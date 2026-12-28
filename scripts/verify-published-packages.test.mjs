import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { verifyPublishedPackage } from "./verify-published-packages.mjs";

const entry = { name: "@tancommerce/example", version: "1.2.3" };
const tarball = "https://registry.npmjs.org/@tancommerce/example/-/example-1.2.3.tgz";
const bytes = "test archive";
const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");

function registry(metadata = {}, archive = bytes) {
  return async (url, init) => {
    assert.equal(new Headers(init?.headers).get("cache-control"), "no-cache");
    if (String(url) === tarball) {
      return new Response(archive);
    }
    assert.equal(url, "https://registry.npmjs.org/%40tancommerce%2Fexample/1.2.3");
    return Response.json({ ...entry, dist: { tarball, integrity }, ...metadata });
  };
}

void test("checks exact metadata and archive integrity", async () => {
  await verifyPublishedPackage(entry, registry());
  await assert.rejects(
    verifyPublishedPackage(entry, registry({ version: "1.2.4" })),
    /does not match/,
  );
  await assert.rejects(
    verifyPublishedPackage(entry, registry({}, "changed")),
    /integrity does not match/,
  );
});

void test("rejects missing versions and untrusted tarball locations", async () => {
  await assert.rejects(
    verifyPublishedPackage(entry, async () => new Response(null, { status: 404 })),
    /HTTP 404/,
  );
  await assert.rejects(
    verifyPublishedPackage(
      entry,
      registry({ dist: { tarball: "https://example.com/file", integrity } }),
    ),
    /invalid/,
  );
  await assert.rejects(verifyPublishedPackage({ name: "../bad", version: "1.2.3" }), /Invalid/);
});

void test("retries registry propagation before verifying the package tarball", async () => {
  let metadataAttempts = 0;
  let archives = 0;
  let delays = 0;
  const fetcher = async (url, init) => {
    if (String(url) === tarball) {
      archives++;
      return new Response(bytes);
    }
    metadataAttempts++;
    if (metadataAttempts === 1) {
      return new Response(null, { status: 404 });
    }
    return registry()(url, init);
  };

  const { verifyPublishedPackageWithRetry } = await import("./verify-published-packages.mjs");
  await verifyPublishedPackageWithRetry(entry, {
    fetcher,
    attempts: 2,
    intervalMs: 7,
    sleep: async (milliseconds) => {
      assert.equal(milliseconds, 7);
      delays++;
    },
  });

  assert.equal(metadataAttempts, 2);
  assert.equal(archives, 1);
  assert.equal(delays, 1);
});

void test("does not retry permanent metadata or integrity errors", async () => {
  let requests = 0;
  const fetcher = async (...args) => {
    requests++;
    return registry({ version: "1.2.4" })(...args);
  };
  const { verifyPublishedPackageWithRetry } = await import("./verify-published-packages.mjs");
  await assert.rejects(
    verifyPublishedPackageWithRetry(entry, {
      fetcher,
      attempts: 3,
      sleep: async () => assert.fail("permanent errors should not be retried"),
    }),
    /does not match/,
  );
  assert.equal(requests, 1);
});

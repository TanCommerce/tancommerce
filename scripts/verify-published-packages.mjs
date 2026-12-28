import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const registry = "https://registry.npmjs.org";
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const version = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Verify the exact published version and its downloadable tarball. */
export async function verifyPublishedPackage(entry, fetcher = fetch) {
  if (!packageName.test(entry?.name ?? "") || !version.test(entry?.version ?? "")) {
    throw new Error("Invalid published package identity.");
  }
  const response = await fetcher(
    registry + "/" + encodeURIComponent(entry.name) + "/" + entry.version,
    {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error("Registry metadata returned HTTP " + response.status);
  }
  const metadata = await response.json();
  if (metadata.name !== entry.name || metadata.version !== entry.version) {
    throw new Error("Registry metadata does not match the published version.");
  }
  const tarball = new URL(metadata.dist?.tarball);
  const integrity = metadata.dist?.integrity;
  if (tarball.origin !== registry || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity ?? "")) {
    throw new Error("Registry tarball or integrity is invalid.");
  }
  const archive = await fetcher(tarball, {
    cache: "no-store",
    headers: { "cache-control": "no-cache" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!archive.ok || !archive.body) {
    throw new Error("Registry tarball returned HTTP " + archive.status);
  }
  const hash = createHash("sha512");
  for await (const chunk of archive.body) {
    hash.update(chunk);
  }
  if ("sha512-" + hash.digest("base64") !== integrity) {
    throw new Error("Registry tarball integrity does not match.");
  }
}

async function main() {
  const packages = JSON.parse(process.env.PUBLISHED_PACKAGES ?? "null");
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error("No published packages were reported.");
  }
  for (const entry of packages) {
    let failure;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await verifyPublishedPackage(entry);
        failure = undefined;
        break;
      } catch (error) {
        failure = error;
        if (attempt < 5) {
          await delay(10_000);
        }
      }
    }
    if (failure) {
      throw new Error(entry.name + "@" + entry.version + ": " + failure.message);
    }
    process.stdout.write("Verified " + entry.name + "@" + entry.version + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

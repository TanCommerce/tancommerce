import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const registry = "https://registry.npmjs.org";
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const version = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const retryableStatuses = new Set([404, 408, 425, 429]);
const maxAttempts = 30;
const retryDelayMs = 10_000;

class RegistryNotReadyError extends Error {
  retryable = true;
}

function assertSuccessfulResponse(response, resource) {
  if (response.ok) {
    return;
  }
  const message = resource + " returned HTTP " + response.status;
  if (retryableStatuses.has(response.status) || response.status >= 500) {
    throw new RegistryNotReadyError(message);
  }
  throw new Error(message);
}

async function registryFetch(fetcher, url, init) {
  try {
    return await fetcher(url, init);
  } catch (error) {
    if (error instanceof TypeError || error?.name === "TimeoutError") {
      throw new RegistryNotReadyError("Registry request failed temporarily", { cause: error });
    }
    throw error;
  }
}

/** Verify the exact published version and its downloadable tarball. */
export async function verifyPublishedPackage(entry, fetcher = fetch) {
  if (!packageName.test(entry?.name ?? "") || !version.test(entry?.version ?? "")) {
    throw new Error("Invalid published package identity.");
  }
  const response = await registryFetch(
    fetcher,
    registry + "/" + encodeURIComponent(entry.name) + "/" + entry.version,
    {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  assertSuccessfulResponse(response, "Registry metadata");
  const metadata = await response.json();
  if (metadata.name !== entry.name || metadata.version !== entry.version) {
    throw new Error("Registry metadata does not match the published version.");
  }
  const tarball = new URL(metadata.dist?.tarball);
  const integrity = metadata.dist?.integrity;
  if (tarball.origin !== registry || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity ?? "")) {
    throw new Error("Registry tarball or integrity is invalid.");
  }
  const archive = await registryFetch(fetcher, tarball, {
    cache: "no-store",
    headers: { "cache-control": "no-cache" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  assertSuccessfulResponse(archive, "Registry tarball");
  if (!archive.body) {
    throw new Error("Registry tarball response has no body.");
  }
  const hash = createHash("sha512");
  for await (const chunk of archive.body) {
    hash.update(chunk);
  }
  if ("sha512-" + hash.digest("base64") !== integrity) {
    throw new Error("Registry tarball integrity does not match.");
  }
}

/** Retry registry propagation and temporary availability failures without republishing. */
export async function verifyPublishedPackageWithRetry(
  entry,
  { fetcher = fetch, attempts = maxAttempts, intervalMs = retryDelayMs, sleep = delay } = {},
) {
  let failure;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await verifyPublishedPackage(entry, fetcher);
      return;
    } catch (error) {
      failure = error;
      if (!error?.retryable || attempt === attempts - 1) {
        break;
      }
      await sleep(intervalMs);
    }
  }
  throw new Error(entry.name + "@" + entry.version + ": " + failure.message, { cause: failure });
}

async function main() {
  const packages = JSON.parse(process.env.PUBLISHED_PACKAGES ?? "null");
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error("No published packages were reported.");
  }
  await Promise.all(
    packages.map(async (entry) => {
      await verifyPublishedPackageWithRetry(entry);
      process.stdout.write("Verified " + entry.name + "@" + entry.version + "\n");
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

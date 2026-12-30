import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyPublishedPackageWithRetry } from "./verify-published-packages.mjs";

/** Read the public package versions declared by this workspace. */
export async function publicWorkspacePackages(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const packages = [];
  const names = new Set();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) {
      continue;
    }
    const manifest = JSON.parse(
      await readFile(join(directory, entry.name, "package.json"), "utf8"),
    );
    if (manifest.private === true) {
      continue;
    }
    if (!manifest.name || !manifest.version || names.has(manifest.name)) {
      throw new Error("Missing or duplicate package identity in " + entry.name);
    }
    names.add(manifest.name);
    packages.push({ name: manifest.name, version: manifest.version });
  }
  if (packages.length === 0) {
    throw new Error("No public workspace packages found.");
  }
  return packages;
}

/** Check every package even when another package is missing from the registry. */
export async function auditRegistryPackages(packages, verify = verifyPublishedPackageWithRetry) {
  const results = await Promise.all(
    packages.map(async (entry) => {
      try {
        await verify(entry, { attempts: 3, intervalMs: 10_000 });
        return { ...entry, verified: true };
      } catch (error) {
        return { ...entry, verified: false, error: error.message };
      }
    }),
  );
  return results;
}

async function main() {
  const results = await auditRegistryPackages(await publicWorkspacePackages("packages"));
  for (const result of results) {
    const identity = result.name + "@" + result.version;
    if (result.verified) {
      process.stdout.write("Verified " + identity + "\n");
    } else {
      process.stderr.write("Unverified " + identity + ": " + result.error + "\n");
    }
  }
  if (results.some((result) => !result.verified)) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

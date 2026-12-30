import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { auditRegistryPackages, publicWorkspacePackages } from "./audit-registry-packages.mjs";

void test("lists public packages and rejects duplicate identities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tancommerce-audit-"));
  try {
    for (const [folder, manifest] of [
      ["core", { name: "tancommerce", version: "1.0.0" }],
      ["private", { name: "starter", version: "0.0.0", private: true }],
    ]) {
      await mkdir(join(directory, folder));
      await writeFile(join(directory, folder, "package.json"), JSON.stringify(manifest));
    }
    assert.deepEqual(await publicWorkspacePackages(directory), [
      { name: "tancommerce", version: "1.0.0" },
    ]);
    await mkdir(join(directory, "duplicate"));
    await writeFile(
      join(directory, "duplicate", "package.json"),
      JSON.stringify({ name: "tancommerce", version: "2.0.0" }),
    );
    await assert.rejects(publicWorkspacePackages(directory), /duplicate/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("reports all results after an individual registry failure", async () => {
  const packages = [
    { name: "tancommerce", version: "1.0.0" },
    { name: "@tancommerce/example", version: "2.0.0" },
  ];
  const results = await auditRegistryPackages(packages, async (entry, options) => {
    assert.equal(options.attempts, 3);
    if (entry.name !== "tancommerce") {
      throw new Error("HTTP 404");
    }
  });
  assert.deepEqual(results, [
    { ...packages[0], verified: true },
    { ...packages[1], verified: false, error: "HTTP 404" },
  ]);
});

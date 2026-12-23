import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const cmsRevision = "41e86d5baadbfb75f15354a5ce45a790b9bb54e6";
const scriptDirectory = import.meta.dirname;
const worktreeRoot = resolve(scriptDirectory, "../..");
const commonGitDirectory = execFileSync(
  "git",
  ["rev-parse", "--path-format=absolute", "--git-common-dir"],
  { cwd: worktreeRoot, encoding: "utf8" },
).trim();
const repositoryRoot = dirname(commonGitDirectory);
const cmsDirectory = join(repositoryRoot, ".tanstack-cms");
const builtRevision = readFileSync(join(cmsDirectory, "revision"), "utf8").trim();

if (builtRevision !== cmsRevision) {
  throw new Error(`Prepared CMS revision ${builtRevision} does not match ${cmsRevision}`);
}

const consumerDirectory = mkdtempSync(join(tmpdir(), "tancommerce-minmax-published-"));
const cmsCorePath = join(cmsDirectory, "core");
const cmsApiPath = join(cmsDirectory, "api");
const cmsStorePath = join(cmsDirectory, "store-postgres");
const cmsCoreArchive = join(consumerDirectory, "cms-core-0.1.0.tgz");
const cmsApiArchive = join(consumerDirectory, "cms-api-0.1.0.tgz");
const cmsStoreArchive = join(consumerDirectory, "cms-store-postgres-0.1.0.tgz");

try {
  for (const [directory, archive] of [
    [cmsCorePath, cmsCoreArchive],
    [cmsApiPath, cmsApiArchive],
    [cmsStorePath, cmsStoreArchive],
  ]) {
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: directory,
      stdio: "pipe",
    });
  }
  writeFileSync(
    join(consumerDirectory, "package.json"),
    `${JSON.stringify(
      {
        name: "tancommerce-minmax-published-consumer",
        private: true,
        type: "module",
        dependencies: {
          "@electric-sql/pglite": "0.6.3",
          "@tancommerce/min-max-quantity": "0.1.0",
          "@tanstack/cms-api": `file:${cmsApiArchive}`,
          "@tanstack/cms-core": `file:${cmsCoreArchive}`,
          "@tanstack/cms-store-postgres": `file:${cmsStoreArchive}`,
          tancommerce: "0.1.0",
        },
      },
      null,
      2,
    )}\n`,
  );
  copyFileSync(
    join(scriptDirectory, "minmax-published-host-test.mjs"),
    join(consumerDirectory, "verify.mjs"),
  );
  execFileSync("npm", ["install", "--ignore-scripts"], {
    cwd: consumerDirectory,
    stdio: "inherit",
  });
  execFileSync("npm", ["ls", "--depth=0"], {
    cwd: consumerDirectory,
    stdio: "pipe",
  });
  execFileSync(process.execPath, ["verify.mjs"], {
    cwd: consumerDirectory,
    stdio: "inherit",
  });
} finally {
  rmSync(consumerDirectory, { recursive: true, force: true });
}

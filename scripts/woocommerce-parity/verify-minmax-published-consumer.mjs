import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const candidate = process.argv.includes("--candidate");
if (process.argv.slice(2).some((arg) => arg !== "--candidate")) {
  throw new Error("Only --candidate is supported.");
}
const consumerDirectory = mkdtempSync(join(tmpdir(), "tancommerce-minmax-published-"));
const coreVersion = JSON.parse(
  readFileSync(join(worktreeRoot, "packages/core/package.json"), "utf8"),
).version;
let candidateCoreVersion = coreVersion;
if (candidate) {
  const planPath = join(consumerDirectory, "release-plan.json");
  execFileSync("pnpm", ["exec", "changeset", "status", "--output", planPath], {
    cwd: worktreeRoot,
    stdio: "pipe",
  });
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  candidateCoreVersion =
    plan.releases.find((release) => release.name === "tancommerce")?.newVersion ?? coreVersion;
}
const candidateVersions = candidate
  ? {
      tancommerce: candidateCoreVersion,
      minMax: JSON.parse(
        readFileSync(join(worktreeRoot, "packages/min-max-quantity/package.json"), "utf8"),
      ).version,
      cmsCore: "0.1.0",
    }
  : undefined;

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
  const coreArchive = join(consumerDirectory, "tancommerce-candidate.tgz");
  const extensionArchive = join(consumerDirectory, "min-max-candidate.tgz");
  if (candidate) {
    for (const [directory, archive] of [
      [join(worktreeRoot, "packages/core"), coreArchive],
      [join(worktreeRoot, "packages/min-max-quantity"), extensionArchive],
    ]) {
      execFileSync("pnpm", ["pack", "--out", archive], { cwd: directory, stdio: "pipe" });
    }
    if (candidateCoreVersion !== coreVersion) {
      // Simulate the pending core release in the disposable consumer archive so
      // npm checks the extension's real peer range against the release version.
      const unpacked = join(consumerDirectory, "core-release-candidate");
      mkdirSync(unpacked);
      execFileSync("tar", ["-xzf", coreArchive, "-C", unpacked]);
      const manifestPath = join(unpacked, "package", "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.version = candidateCoreVersion;
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
      execFileSync("tar", ["-czf", coreArchive, "-C", unpacked, "package"]);
    }
  }
  const artifactSha256 = candidate
    ? Object.fromEntries(
        [
          ["tancommerce", coreArchive],
          ["minMax", extensionArchive],
          ["cmsCore", cmsCoreArchive],
          ["cmsApi", cmsApiArchive],
          ["cmsStorePostgres", cmsStoreArchive],
        ].map(([name, path]) => [
          name,
          createHash("sha256").update(readFileSync(path)).digest("hex"),
        ]),
      )
    : undefined;
  writeFileSync(
    join(consumerDirectory, "package.json"),
    `${JSON.stringify(
      {
        name: "tancommerce-minmax-published-consumer",
        private: true,
        type: "module",
        dependencies: {
          "@electric-sql/pglite": "0.6.3",
          "@tancommerce/min-max-quantity": candidate ? `file:${extensionArchive}` : "0.1.0",
          "@tanstack/cms-api": `file:${cmsApiArchive}`,
          "@tanstack/cms-core": `file:${cmsCoreArchive}`,
          "@tanstack/cms-store-postgres": `file:${cmsStoreArchive}`,
          tancommerce: candidate ? `file:${coreArchive}` : "0.1.0",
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
    env: {
      ...process.env,
      ...(candidateVersions
        ? {
            TANCOMMERCE_EXPECTED_PACKAGE_VERSIONS: JSON.stringify(candidateVersions),
            TANCOMMERCE_CANDIDATE_SHA256: JSON.stringify(artifactSha256),
          }
        : { TANCOMMERCE_EXPECTED_PACKAGE_VERSIONS: "", TANCOMMERCE_CANDIDATE_SHA256: "" }),
    },
  });
} finally {
  rmSync(consumerDirectory, { recursive: true, force: true });
}

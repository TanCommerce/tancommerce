import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const cms = join(root, ".tanstack-cms");
const expectedRevision = "41e86d5baadbfb75f15354a5ce45a790b9bb54e6";
if (readFileSync(join(cms, "revision"), "utf8").trim() !== expectedRevision) {
  throw new Error("Prepared CMS revision does not match the verified source revision.");
}
const version = JSON.parse(readFileSync(join(root, "packages/core/package.json"), "utf8")).version;
const directory = mkdtempSync(join(tmpdir(), "tancommerce-operator-published-"));
try {
  const dependencies = { tancommerce: version, "@electric-sql/pglite": "0.6.3" };
  for (const [name, folder] of [
    ["@tanstack/cms-core", "core"],
    ["@tanstack/cms-api", "api"],
    ["@tanstack/cms-store-postgres", "store-postgres"],
  ]) {
    const archive = join(directory, folder + ".tgz");
    execFileSync("pnpm", ["pack", "--out", archive], { cwd: join(cms, folder), stdio: "pipe" });
    dependencies[name] = "file:" + archive;
    const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    process.stdout.write(name + " source archive SHA256 " + digest + "\n");
  }
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies }),
  );
  copyFileSync(
    join(root, "packages/starter/scripts/verify-operator-status-host.mjs"),
    join(directory, "verify.mjs"),
  );
  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: directory,
    stdio: "inherit",
  });
  execFileSync("npm", ["ls", "--depth=0"], { cwd: directory, stdio: "inherit" });
  execFileSync(process.execPath, ["verify.mjs"], { cwd: directory, stdio: "inherit" });
} finally {
  rmSync(directory, { recursive: true, force: true });
}

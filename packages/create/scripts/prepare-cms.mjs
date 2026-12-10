import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = dependencies.tancommerce;
const temp = mkdtempSync(join(tmpdir(), "tancommerce-cms-"));
try {
  execFileSync(
    "npm",
    ["pack", `tancommerce@${version}`, "--ignore-scripts", "--registry=https://registry.npmjs.org"],
    {
      cwd: temp,
      stdio: "inherit",
    },
  );
  execFileSync("tar", ["-xzf", `tancommerce-${version}.tgz`], { cwd: temp, stdio: "inherit" });
  execFileSync(process.execPath, [join(temp, "package/scripts/prepare-cms.mjs")], {
    cwd: root,
    stdio: "inherit",
  });
} finally {
  rmSync(temp, { recursive: true, force: true });
}

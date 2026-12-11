import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = dependencies.tancommerce;
const temp = mkdtempSync(join(tmpdir(), "tancommerce-cms-"));
try {
  const source = version.startsWith("file:")
    ? resolve(root, version.slice("file:".length))
    : `tancommerce@${version}`;
  const archive = execFileSync(
    "npm",
    ["pack", source, "--ignore-scripts", "--registry=https://registry.npmjs.org"],
    {
      cwd: temp,
      encoding: "utf8",
    },
  ).trim();
  if (!archive || basename(archive) !== archive) {
    throw new Error("npm pack did not return a valid package archive name");
  }
  execFileSync("tar", ["-xzf", archive], { cwd: temp, stdio: "inherit" });
  const packedPackage = JSON.parse(readFileSync(join(temp, "package/package.json"), "utf8"));
  if (packedPackage.name !== "tancommerce") {
    throw new Error("The selected package must be named tancommerce");
  }
  execFileSync(process.execPath, [join(temp, "package/scripts/prepare-cms.mjs")], {
    cwd: root,
    stdio: "inherit",
  });
} finally {
  rmSync(temp, { recursive: true, force: true });
}

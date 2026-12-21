import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const source = "https://github.com/TanStack/cms.git";
const commit = "41e86d5baadbfb75f15354a5ce45a790b9bb54e6";
const packages = ["core", "api", "store-postgres", "ui-react", "client"];
const destination = resolve(".tanstack-cms");
mkdirSync(destination, { recursive: true });
const work = mkdtempSync(join(destination, ".build-"));
const checkout = join(work, "cms");
const output = join(work, "packages");

function run(command, args, cwd = checkout) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

try {
  mkdirSync(checkout);
  mkdirSync(output);
  run("git", ["init", "-q"]);
  run("git", ["fetch", "--depth=1", source, commit]);
  run("git", ["checkout", "--detach", "FETCH_HEAD"]);
  // The pinned CMS needs portable types in its declaration build.
  run("git", ["apply", "--unidiff-zero", join(import.meta.dirname, "cms-ui-session.patch")]);
  // Remove after TanStack/cms#81 is merged and the CMS pin includes its fix.
  run("git", ["apply", join(import.meta.dirname, "cms-content-theme.patch")]);
  // Remove after TanStack/cms#82 is merged and the CMS pin includes its fix.
  run("git", ["apply", join(import.meta.dirname, "cms-list-summary-columns.patch")]);
  run("pnpm", [
    "--filter",
    "@tanstack/cms-ui-react...",
    "--filter",
    "@tanstack/cms-client...",
    "install",
    "--frozen-lockfile",
  ]);

  for (const name of packages) {
    const directory = join(checkout, "packages", name);
    const target = join(output, name);
    const archive = join(work, `${name}.tgz`);
    run("pnpm", ["run", "build"], directory);
    run("pnpm", ["pack", "--out", archive], directory);
    mkdirSync(target);
    run("tar", ["-xzf", archive, "--strip-components=1", "-C", target]);
  }

  writeFileSync(join(output, "revision"), `${commit}\n`);
  const copyAssets = "copy-pglite-assets.mjs";
  copyFileSync(join(checkout, "scripts", copyAssets), join(output, copyAssets));
  for (const name of [...packages, "revision", copyAssets]) {
    const target = join(destination, name);
    rmSync(target, { recursive: true, force: true });
    renameSync(join(output, name), target);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

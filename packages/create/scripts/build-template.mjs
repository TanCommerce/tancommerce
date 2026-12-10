import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const starter = join(root, "packages/starter");
const output = resolve(import.meta.dirname, "../template");
const manifest = JSON.parse(readFileSync(join(starter, "package.json"), "utf8"));
const { engines, packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { dev, start, test, "seed:demo": seedDemo } = manifest.scripts;

function projectConfig(key) {
  return JSON.parse(
    execFileSync("pnpm", ["config", "get", key, "--location", "project", "--json"], {
      cwd: root,
      encoding: "utf8",
    }),
  );
}

const catalog = projectConfig("catalog");
const overrides = projectConfig("overrides");
const releaseAgeExclusions = projectConfig("minimumReleaseAgeExclude");
const workspace = [
  "# Managed dependency versions for the TanCommerce starter.",
  "catalog:",
  ...Object.entries(catalog).map(
    ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
  ),
  "",
  "overrides:",
  ...Object.entries(overrides).map(
    ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
  ),
  "",
  "minimumReleaseAgeExclude:",
  ...releaseAgeExclusions.map((entry) => `  - ${JSON.stringify(entry)}`),
  "",
].join("\n");

rmSync(output, { recursive: true, force: true });
mkdirSync(output);
for (const name of ["src", "scripts", "tests", "tsconfig.json", "vite.config.ts"]) {
  cpSync(join(starter, name), join(output, name), {
    recursive: true,
    filter: (source) => !["routeTree.gen.ts", ".DS_Store"].includes(basename(source)),
  });
}
cpSync(join(root, "LICENSE"), join(output, "LICENSE"));
cpSync(join(starter, ".gitignore"), join(output, "gitignore"));
cpSync(join(import.meta.dirname, "prepare-cms.mjs"), join(output, "scripts/prepare-cms.mjs"));
cpSync(join(import.meta.dirname, "starter-readme.md"), join(output, "README.md"));

// Standalone installs use the last verified registry release, including its CMS source pin.
const standalone = {
  name: "tancommerce-store",
  private: true,
  type: "module",
  engines,
  packageManager,
  scripts: {
    "seed:demo": seedDemo,
    dev,
    build: "vp build && node .tanstack-cms/copy-pglite-assets.mjs",
    start,
    test,
  },
  dependencies: { ...manifest.dependencies, tancommerce: "0.1.0-alpha.0" },
  devDependencies: manifest.devDependencies,
};
writeFileSync(join(output, "package.json"), `${JSON.stringify(standalone, null, 2)}\n`);
writeFileSync(join(output, "pnpm-workspace.yaml"), workspace);

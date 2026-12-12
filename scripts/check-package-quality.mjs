import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const run = (args, cwd = root) => execFileSync("pnpm", args, { cwd, stdio: "inherit" });

for (const name of ["core", "min-max-quantity"]) {
  run(
    ["exec", "kiira", "check", "--entry", "README.md", "--config", "../../kiira.config.json"],
    join(root, "packages", name),
  );
}

for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
  if (!entry.isDirectory()) {
    continue;
  }
  const path = join(root, "packages", entry.name);
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      continue;
    }
    throw error;
  }
  if (!pkg.private) {
    run(["exec", "publint", path, "--strict"]);
  }
}

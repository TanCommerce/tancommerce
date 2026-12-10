import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const vp = fileURLToPath(import.meta.resolve("vite-plus/bin"));

function run(...args) {
  execFileSync(process.execPath, [vp, ...args], { stdio: "inherit" });
}

// Build the plugin before Vite loads the starter's config to plan workspace tasks.
run("run", "--filter", "tancommerce", "build");
run("run", "--filter", "./packages/*", "--filter", "!tancommerce", "build");

if (process.argv[2] === "--ready") {
  run("check");
  run("run", "-r", "test");
}

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const run = (args, cwd = root) => execFileSync("pnpm", args, { cwd, stdio: "inherit" });

run(["exec", "kiira", "check", "--config", "kiira.root.config.json"]);

/** Package READMEs with TypeScript fences checked against that package's types. */
const packages = [
  { name: "core", config: "../../kiira.config.json" },
  { name: "min-max-quantity", config: "../../kiira.config.json" },
  { name: "paystack", config: "../../kiira.config.json" },
  { name: "flutterwave", config: "../../kiira.flutterwave.config.json" },
  { name: "starter", config: "../../kiira.config.json" },
];

for (const { name, config } of packages) {
  run(
    ["exec", "kiira", "check", "--entry", "README.md", "--config", config],
    resolve(root, "packages", name),
  );
}

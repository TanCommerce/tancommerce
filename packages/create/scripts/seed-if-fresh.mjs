import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

// A database directory means this storefront has already been initialized.
// Never restore demo data into an existing shop on subsequent starts.
if (!existsSync(".data")) {
  execFileSync("pnpm", ["run", "seed:demo"], { stdio: "inherit" });
}

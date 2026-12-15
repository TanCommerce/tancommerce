import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const run = (script) =>
  execFileSync(process.execPath, [resolve(root, "scripts", script)], {
    cwd: root,
    stdio: "inherit",
  });

run("check-kiira.mjs");
run("check-publint.mjs");
run("scan-dangling-dts.mjs");

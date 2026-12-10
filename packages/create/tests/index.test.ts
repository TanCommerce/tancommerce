import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

test("refuses to scaffold into a directory containing a user's file", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-test-"));
  try {
    const existing = join(directory, "package.json");
    writeFileSync(existing, '{"name":"existing"}\n');
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, directory], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Choose a new or empty directory");
    expect(readFileSync(existing, "utf8")).toBe('{"name":"existing"}\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

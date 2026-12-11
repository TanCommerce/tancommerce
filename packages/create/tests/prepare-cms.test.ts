import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

test("prepares CMS from the exact local core package selected by a generated project", () => {
  const temp = mkdtempSync(join(tmpdir(), "tancommerce-prepare-test-"));
  try {
    const project = join(temp, "shop");
    const candidate = join(temp, "candidate");
    mkdirSync(join(project, "scripts"), { recursive: true });
    mkdirSync(join(candidate, "package", "scripts"), { recursive: true });
    writeFileSync(
      join(candidate, "package", "package.json"),
      '{"name":"tancommerce","version":"1.2.3"}',
    );
    writeFileSync(
      join(candidate, "package", "scripts", "prepare-cms.mjs"),
      'import { writeFileSync } from "node:fs"; writeFileSync("prepared.txt", "candidate 1.2.3");',
    );
    const archive = join(temp, "core-candidate.tgz");
    execFileSync("tar", ["-czf", archive, "-C", candidate, "package"]);
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ dependencies: { tancommerce: `file:${archive}` } }),
    );
    cpSync(
      fileURLToPath(new URL("../scripts/prepare-cms.mjs", import.meta.url)),
      join(project, "scripts", "prepare-cms.mjs"),
    );

    const result = spawnSync(process.execPath, [join(project, "scripts", "prepare-cms.mjs")], {
      cwd: project,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(readFileSync(join(project, "prepared.txt"), "utf8")).toBe("candidate 1.2.3");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);

test("rejects a candidate with a different package name before running its preparation script", () => {
  const temp = mkdtempSync(join(tmpdir(), "tancommerce-prepare-test-"));
  try {
    const project = join(temp, "shop");
    const candidate = join(temp, "candidate");
    mkdirSync(join(project, "scripts"), { recursive: true });
    mkdirSync(join(candidate, "package", "scripts"), { recursive: true });
    writeFileSync(
      join(candidate, "package", "package.json"),
      '{"name":"other-package","version":"1.2.3"}',
    );
    writeFileSync(
      join(candidate, "package", "scripts", "prepare-cms.mjs"),
      'import { writeFileSync } from "node:fs"; writeFileSync("prepared.txt", "wrong package");',
    );
    const archive = join(temp, "candidate.tgz");
    execFileSync("tar", ["-czf", archive, "-C", candidate, "package"]);
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ dependencies: { tancommerce: `file:${archive}` } }),
    );
    cpSync(
      fileURLToPath(new URL("../scripts/prepare-cms.mjs", import.meta.url)),
      join(project, "scripts", "prepare-cms.mjs"),
    );

    const result = spawnSync(process.execPath, [join(project, "scripts", "prepare-cms.mjs")], {
      cwd: project,
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The selected package must be named tancommerce");
    expect(() => readFileSync(join(project, "prepared.txt"))).toThrow();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);

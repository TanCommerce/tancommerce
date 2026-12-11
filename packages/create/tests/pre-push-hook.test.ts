import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vite-plus/test";

it("clears the invoking Git repository context before preparing the CMS", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-hook-test-"));
  try {
    const vp = join(directory, "vp");
    writeFileSync(
      vp,
      '#!/bin/sh\n[ -z "${GIT_DIR+x}" ] && [ -z "${GIT_WORK_TREE+x}" ] && [ -z "${GIT_INDEX_FILE+x}" ]\n',
    );
    chmodSync(vp, 0o755);
    const hook = resolve(import.meta.dirname, "../../../.vite-hooks/pre-push");
    const result = spawnSync("sh", [hook], {
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GIT_DIR: "/example/git-dir",
        GIT_WORK_TREE: "/example/worktree",
        GIT_INDEX_FILE: "/example/index",
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

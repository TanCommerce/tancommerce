#!/usr/bin/env node
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const usage = "Usage: npm create @tancommerce@latest <directory>\n";
const [directory, ...extraArgs] = process.argv.slice(2);

if (directory === "--help" || directory === "-h") {
  process.stdout.write(usage);
} else if (!directory?.trim() || directory.startsWith("-") || extraArgs.length > 0) {
  process.stderr.write(usage);
  process.exitCode = 1;
} else {
  try {
    const target = resolve(directory);
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (existing && (!existing.isDirectory() || readdirSync(target).length > 0)) {
      throw new Error(`Choose a new or empty directory. ${target} already contains data.`);
    }

    const parent = dirname(target);
    mkdirSync(parent, { recursive: true });
    const staged = mkdtempSync(join(parent, ".tancommerce-"));
    try {
      cpSync(resolve(import.meta.dirname, "../template"), staged, { recursive: true });
      renameSync(join(staged, "gitignore"), join(staged, ".gitignore"));
      if (existing) {
        rmdirSync(target);
      }
      renameSync(staged, target);
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }

    process.stdout.write(
      `Created ${target}\n\nIn the new project, run:\n  node scripts/prepare-cms.mjs\n  pnpm install\n  pnpm run seed:demo  # optional\n  pnpm run dev\n`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

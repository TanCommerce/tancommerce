#!/usr/bin/env node
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const usage =
  "Usage: npm create @tancommerce@latest <directory> [--checkout | --core-tarball <path>]\n";
const [directory, ...extraArgs] = process.argv.slice(2);
const candidate = extraArgs.length === 2 && extraArgs[0] === "--core-tarball" ? extraArgs[1] : null;
const checkout = extraArgs.length === 1 && extraArgs[0] === "--checkout";

if (directory === "--help" || directory === "-h") {
  process.stdout.write(usage);
} else if (
  !directory?.trim() ||
  directory.startsWith("-") ||
  (extraArgs.length > 0 && !candidate && !checkout)
) {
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
      const candidatePath = candidate ? resolve(candidate) : null;
      if (candidatePath && !lstatSync(candidatePath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Core candidate does not exist or is not a file: ${candidatePath}`);
      }
      cpSync(
        resolve(
          import.meta.dirname,
          candidatePath
            ? "../template-checkout"
            : checkout
              ? "../template-checkout-stable"
              : "../template",
        ),
        staged,
        {
          recursive: true,
        },
      );
      if (candidatePath) {
        const manifestPath = join(staged, "package.json");
        const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (
          !manifest ||
          typeof manifest !== "object" ||
          !("dependencies" in manifest) ||
          !manifest.dependencies ||
          typeof manifest.dependencies !== "object" ||
          !("tancommerce" in manifest.dependencies)
        ) {
          throw new Error("The checkout template has an invalid package manifest.");
        }
        manifest.dependencies.tancommerce = `file:${candidatePath}`;
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      }
      renameSync(join(staged, "gitignore"), join(staged, ".gitignore"));
      if (existing) {
        rmdirSync(target);
      }
      renameSync(staged, target);
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }

    process.stdout.write(
      `Created ${target}\n\nIn the new project, run:\n  node scripts/prepare-cms.mjs\n  pnpm install\n  pnpm run dev\n\nThe first development start seeds the demo catalog into a new local database. Run pnpm run dev:empty to start without sample products.\n`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

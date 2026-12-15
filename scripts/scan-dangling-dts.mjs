#!/usr/bin/env node
/**
 * Scan built package declarations for dangling relative imports.
 * Adapted from TanStack CMS scripts/scan-dangling-dts.mjs for `.d.mts` emit.
 *
 * Run after a packages build: `vp run build && vp run test:dts`
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PACKAGE_ROOTS = [join(ROOT, "packages")];

/** @param {string} dir @param {string[]} out */
function walkDeclarations(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const st = statSync(path);
    if (st.isDirectory()) {
      if (entry !== "node_modules") {
        walkDeclarations(path, out);
      }
    } else if (
      (entry.endsWith(".d.ts") || entry.endsWith(".d.mts") || entry.endsWith(".d.cts")) &&
      !entry.endsWith(".map")
    ) {
      out.push(path);
    }
  }
  return out;
}

/**
 * @param {string} fromFile
 * @param {string} specifier
 */
function resolves(fromFile, specifier) {
  const abs = resolve(dirname(fromFile), specifier);

  if (/\.(js|mjs|cjs)$/.test(specifier)) {
    const noext = abs.replace(/\.(js|mjs|cjs)$/, "");
    return [".d.ts", ".d.mts", ".d.cts", ".ts", ".tsx"].some((ext) => existsSync(noext + ext));
  }

  return (
    [".d.ts", ".d.mts", ".d.cts", ".ts", ".tsx"].some((ext) => existsSync(abs + ext)) ||
    ["/index.d.ts", "/index.d.mts", "/index.ts"].some((suffix) => existsSync(abs + suffix))
  );
}

const IMPORT_RE = /(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g;

/** @param {string} src */
function stripComments(src) {
  return src.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^\s*\/\/.*$/gm, "");
}

/** @param {string} root */
function packageDists(root) {
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root)
    .filter((name) => {
      try {
        return statSync(join(root, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .map((name) => join(root, name, "dist"))
    .filter((dir) => existsSync(dir));
}

const dists = PACKAGE_ROOTS.flatMap(packageDists);

if (dists.length === 0) {
  console.error(
    "scan-dangling-dts: no packages/*/dist directories found — nothing to scan. Skipping.",
  );
  process.exit(0);
}

/** @type {string[]} */
const findings = [];
let filesScanned = 0;

for (const dist of dists) {
  for (const file of walkDeclarations(dist)) {
    filesScanned += 1;
    const src = stripComments(readFileSync(file, "utf8"));
    IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = IMPORT_RE.exec(src))) {
      const specifier = match[1];
      if (!resolves(file, specifier)) {
        findings.push(`${specifier} <- ${relative(ROOT, file)}`);
      }
    }
  }
}

const unique = [...new Set(findings)].sort((a, b) => a.localeCompare(b));

if (unique.length === 0) {
  console.error(
    `scan-dangling-dts: clean (${filesScanned} declaration files across ${dists.length} package dist dirs)`,
  );
  process.exit(0);
}

console.error("scan-dangling-dts: dangling relative imports in published declarations:\n");
console.error(unique.join("\n"));
console.error(
  `\n${unique.length} dangling specifier(s). Prefer concrete module paths so declarations resolve under bundler/node16/nodenext.`,
);
process.exit(1);

/**
 * Verify relative Markdown links (and optional heading anchors) in tracked docs.
 * Adapted from TanStack CMS scripts/verify-links.ts for this repo's layout.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { glob } from "node:fs/promises";

const root = resolve(import.meta.dirname, "..");
const errors = [];

const ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".svg",
  ".webp",
  ".avif",
  ".ico",
  ".pdf",
]);

const LINK_RE = /!\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function isRelativeLink(link) {
  return (
    !link.startsWith("/") &&
    !link.startsWith("http://") &&
    !link.startsWith("https://") &&
    !link.startsWith("//") &&
    !link.startsWith("mailto:") &&
    !link.startsWith("tel:")
  );
}

/** GitHub-ish heading slug used by relative Markdown anchors. */
function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
    .replaceAll(/\s+/g, "-");
}

function headingsIn(file) {
  if (!existsSync(file) || !file.endsWith(".md")) {
    return new Set();
  }
  const slugs = new Set();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^(#{1,6})\s+(.+)$/.exec(line);
    if (match) {
      slugs.add(slugify(match[2].replaceAll("`", "")));
    }
  }
  return slugs;
}

function resolveTarget(fromFile, linkWithoutHash) {
  if (!linkWithoutHash) {
    return fromFile;
  }
  const abs = resolve(fromFile, "..", linkWithoutHash);
  if (ASSET_EXTENSIONS.has(extname(linkWithoutHash).toLowerCase())) {
    return abs;
  }
  if (existsSync(abs)) {
    if (statSync(abs).isDirectory()) {
      const readme = join(abs, "README.md");
      return existsSync(readme) ? readme : abs;
    }
    return abs;
  }
  if (!extname(linkWithoutHash) && existsSync(`${abs}.md`)) {
    return `${abs}.md`;
  }
  return abs;
}

function checkLink(file, link) {
  const [pathPart, hash] = link.split("#");
  const target = resolveTarget(file, pathPart ?? "");

  if (pathPart) {
    if (!existsSync(target)) {
      errors.push({ file, link, resolved: target, reason: "Not found" });
      return;
    }
  }

  if (hash) {
    const doc = pathPart ? target : file;
    if (!doc.endsWith(".md")) {
      return;
    }
    const slugs = headingsIn(doc);
    if (!slugs.has(hash.toLowerCase())) {
      errors.push({
        file,
        link,
        resolved: `${doc}#${hash}`,
        reason: "Missing heading anchor",
      });
    }
  }
}

const patterns = [
  "README.md",
  "CONTRIBUTING.md",
  "ACCESSIBILITY.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "SUPPORT.md",
  "RESUME.md",
  "AGENTS.md",
  "packages/*/README.md",
  "packages/starter/demo-deploy/README.md",
  "packages/create/scripts/*readme.md",
  "docs/**/*.md",
  "docs-site/README.md",
];

const files = [];
for (const pattern of patterns) {
  for await (const entry of glob(pattern, { cwd: root })) {
    files.push(resolve(root, entry));
  }
}

const unique = [...new Set(files)].sort((a, b) => a.localeCompare(b));
console.error(`Checking ${unique.length} markdown files for relative links`);

for (const file of unique) {
  const content = readFileSync(file, "utf8");
  LINK_RE.lastIndex = 0;
  let match;
  while ((match = LINK_RE.exec(content))) {
    const link = match[1] ?? match[2];
    if (link && isRelativeLink(link)) {
      checkLink(file, link);
    }
  }
}

if (errors.length > 0) {
  console.error(`\nFound ${errors.length} broken link(s):`);
  for (const err of errors) {
    console.error(
      `${err.file}\n  link: ${err.link}\n  resolved: ${err.resolved}\n  why: ${err.reason}\n`,
    );
  }
  process.exit(1);
}

console.error("No broken relative links found.");

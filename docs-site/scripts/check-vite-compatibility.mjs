import { createRequire } from "node:module";

const requireFromDocs = createRequire(import.meta.url);
const vitePlusManifest = requireFromDocs.resolve("vite-plus/package.json");
const requireFromVitePlus = createRequire(vitePlusManifest);
const vitePlus = requireFromDocs(vitePlusManifest);
const docsVite = requireFromDocs("vite/package.json");
const bundledVite = requireFromVitePlus("vite/package.json");

if (docsVite.name !== bundledVite.name || docsVite.version !== bundledVite.version) {
  console.error(
    `Docs Vite compatibility check failed. vite-plus@${vitePlus.version} uses ${bundledVite.name}@${bundledVite.version}, but the docs site resolves ${docsVite.name}@${docsVite.version}. Update docs-site/package.json and regenerate docs-site/pnpm-lock.yaml together.`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `Docs Vite compatibility check passed with ${bundledVite.name}@${bundledVite.version}.`,
  );
}

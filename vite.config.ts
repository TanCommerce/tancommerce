import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    // Changesets writes multi-paragraph notes with space-only blank lines.
    ignorePatterns: ["**/CHANGELOG.md"],
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: cloudflare.ignorePatterns,
    options: { typeCheck: true, typeAware: true },
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      { name: "landmines", specifier: "@interfere/landmines" },
    ],
    rules: {
      "landmines/no-conditional-expect": "error",
      "landmines/no-flake-masking": "error",
      "landmines/no-silent-catch": "error",
      "landmines/strict-msw": "error",
      "no-console": ["error", { allow: ["error"] }],
      "typescript/no-non-null-assertion": "off",
      "vite-plus/prefer-vite-plus-imports": "error",
    },
  },
  run: {
    // Verification and setup commands must run each time. Opt in to caching
    // explicitly for individual invocations when their results are reusable.
    cache: false,
  },
});

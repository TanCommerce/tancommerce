import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      definition: "src/definition.ts",
      display: "src/price-display.ts",
    },
    deps: { resolveDepSubpath: true },
    dts: { generator: "tsrs" },
    exports: true,
  },
  test: { passWithNoTests: true },
});

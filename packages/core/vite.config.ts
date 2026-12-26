import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    // Node 26's fork pool can lose Vitest's suite context when files run together.
    pool: Number(process.versions.node.split(".")[0]) >= 26 ? "threads" : "forks",
    typecheck: {
      enabled: true,
      include: ["tests/checkout-client-types.test.ts"],
      tsconfig: "./tsconfig.type-tests.json",
    },
  },
  pack: {
    entry: {
      index: "src/index.ts",
      catalog: "src/catalog.ts",
      definition: "src/definition.ts",
      admin: "src/admin.tsx",
      money: "src/money.ts",
      "shipping-providers": "src/shipping-providers.ts",
      "shopper-address": "src/shopper-address.ts",
      "payment-provider/index": "src/payment-provider/index.ts",
    },
    deps: {
      // tsdown <0.23 compatibility: resolve external dependency subpaths.
      // Remove to preserve subpath imports as written (the new default).
      // https://tsdown.dev/options/dependencies#deps-resolvedepsubpath
      resolveDepSubpath: true,
    },
    dts: {
      generator: "tsrs",
    },
    exports: true,
  },
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const vp = fileURLToPath(import.meta.resolve("vite-plus/bin"));

function run(...args) {
  execFileSync(process.execPath, [vp, ...args], { stdio: "inherit" });
}

// Build the plugin before Vite loads the starter's config to plan workspace tasks.
// These package builds are deterministic and explicitly opt into Vite Task caching.
run("run", "--cache", "--filter", "tancommerce", "build");
// The starter imports the optional add-on plugin while its Vite config is loaded.
run("run", "--cache", "--filter", "@tancommerce/product-add-ons", "build");
run("run", "--cache", "--filter", "@tancommerce/product-bundles", "build");
run(
  "run",
  "--cache",
  "--filter",
  "./packages/*",
  "--filter",
  "!tancommerce",
  "--filter",
  "!@tancommerce/create",
  "build",
);
// The creator also generates gitignored templates used by npm pack and smoke tests.
run("run", "--no-cache", "--filter", "@tancommerce/create", "build");

if (process.argv[2] === "--ready") {
  run("check");
  run("run", "test:hygiene");
  execFileSync(
    process.execPath,
    [
      "--test",
      "scripts/verify-published-packages.test.mjs",
      "scripts/woocommerce-parity/migration-shipping-class.test.mjs",
      "scripts/audit-registry-packages.test.mjs",
      "scripts/woocommerce-parity/core-evidence-index.test.mjs",
      "scripts/woocommerce-parity/migration-preview.test.mjs",
      "scripts/woocommerce-parity/assess-paypal-migration.test.mjs",
      "scripts/woocommerce-parity/migration-rehearsal.test.mjs",
      "scripts/woocommerce-parity/migration-historical-guest-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-paid-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-fee-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-untaxed-fee-refunded-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-taxed-fee-refunded-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-adjusted-taxed-fee-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-taxed-fee-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-refunded-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-refund-rehearsal.test.mjs",
      "scripts/woocommerce-parity/migration-historical-shipping-adjusted-orders.test.mjs",
      "scripts/woocommerce-parity/migration-historical-taxed-shipping-orders.test.mjs",
      "scripts/woocommerce-parity/reconcile-historical-payments.test.mjs",
      "scripts/woocommerce-parity/migration-variable-catalog.test.mjs",
      "scripts/woocommerce-parity/migration-variable-csv.test.mjs",
      "scripts/woocommerce-parity/migration-addon-csv.test.mjs",
      "scripts/woocommerce-parity/reconcile-variable-catalog.test.mjs",
      "scripts/woocommerce-parity/migration-tax-csv.test.mjs",
      "scripts/woocommerce-parity/migration-tax-classes.test.mjs",
      "scripts/woocommerce-parity/reconcile-customers.test.mjs",
      "scripts/woocommerce-parity/reconcile-orders.test.mjs",
      "scripts/woocommerce-parity/reconcile-order-payments.test.mjs",
      "scripts/woocommerce-parity/reconcile-order-financials.test.mjs",
      "scripts/woocommerce-parity/reconcile-refunds.test.mjs",
      "scripts/woocommerce-parity/reconcile-tax-rates.test.mjs",
    ],
    {
      stdio: "inherit",
    },
  );
  // Keep package test tasks sequential: several core PGlite suites contend for
  // the same CPU and connection budget when Vite+ runs all workspace tests at once.
  if (process.env.TANCOMMERCE_SKIP_CORE_TESTS === "1") {
    run(
      "run",
      "--filter",
      "./packages/*",
      "--filter",
      "!tancommerce",
      ...(process.env.TANCOMMERCE_SKIP_STARTER_TESTS === "1"
        ? ["--filter", "!@tancommerce/starter"]
        : []),
      "--concurrency-limit",
      "1",
      "test",
    );
  } else {
    run("run", "-r", "--concurrency-limit", "1", "test");
  }
}

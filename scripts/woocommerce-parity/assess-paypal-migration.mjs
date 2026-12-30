import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const version = "11.4.1";

/**
 * Assess the pinned WooCommerce PayPal Standard loading policy against a local
 * snapshot. The caller must supply the actual stored settings and order export.
 */
export function assessPayPalMigration(snapshot) {
  if (
    snapshot?.woocommerceVersion !== version ||
    !["yes", "no"].includes(snapshot.paypal?.enabled) ||
    !["", "yes", "no"].includes(snapshot.paypal?.shouldLoad) ||
    !Array.isArray(snapshot.orders)
  ) {
    throw new Error("Expected WooCommerce 11.4.1 settings and an explicit order export.");
  }
  const seen = new Set();
  const paypalOrders = [];
  for (const order of snapshot.orders) {
    if (
      !Number.isSafeInteger(order?.id) ||
      order.id < 1 ||
      seen.has(order.id) ||
      typeof order.payment_method !== "string" ||
      !/^(?:[a-z0-9_-]{1,128})?$/.test(order.payment_method)
    ) {
      throw new Error("Invalid or duplicate order identity or payment method.");
    }
    seen.add(order.id);
    if (order.payment_method === "paypal") {
      paypalOrders.push(order.id);
    }
  }
  const enabled = snapshot.paypal.enabled === "yes";
  const storedPolicy = snapshot.paypal.shouldLoad;
  // Woo initializes the stored option only when it is empty.
  const initialPolicy =
    storedPolicy === "" ? (enabled || paypalOrders.length > 0 ? "yes" : "no") : null;
  const shouldLoad = enabled || (initialPolicy ?? storedPolicy) === "yes";
  const blockers = [];
  if (shouldLoad) {
    blockers.push("paypal_legacy_gateway_integration_unavailable");
  }
  if (enabled) {
    blockers.push("paypal_checkout_provider_not_configured");
  }
  if (paypalOrders.length > 0) {
    blockers.push("historical_paypal_provider_reconciliation_required");
  }
  blockers.push("independent_export_completeness_and_host_review_required");
  return {
    referenceVersion: version,
    scope: "paypal-standard-loading-and-migration-assessment",
    canCutOver: false,
    shouldLoad,
    initialPolicy,
    checkoutEnabledAtSource: enabled,
    observedOrderCount: snapshot.orders.length,
    paypalOrderIds: paypalOrders.sort((a, b) => a - b),
    blockers,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = process.argv[2];
    const json = input ? await readFile(input, "utf8") : readFileSync(0, "utf8");
    const report = assessPayPalMigration(JSON.parse(json));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    process.exitCode = report.blockers.length > 1 ? 1 : 0;
  } catch {
    process.stderr.write("Invalid PayPal migration assessment input.\n");
    process.exitCode = 2;
  }
}

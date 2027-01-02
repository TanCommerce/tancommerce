import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");

/** Prepare unpaid orders with one untaxed shipping charge and no other adjustments. */
export function planHistoricalShippingOrders({ source, mappings, sourceKey, accountOwners }) {
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100
  ) {
    throw new Error("Expected a bounded WooCommerce 11.4.1 snapshot.");
  }
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    const line =
      Array.isArray(order?.shipping_lines) && order.shipping_lines.length === 1
        ? order.shipping_lines[0]
        : null;
    const shipping = minorUnits(order?.shipping_total, 2);
    const total = minorUnits(order?.total, 2);
    const instanceId =
      Number.isSafeInteger(line?.instance_id) && line.instance_id >= 0
        ? String(line.instance_id)
        : line?.instance_id;
    const valid =
      Number.isSafeInteger(order?.id) &&
      order.id > 0 &&
      !seen.has(order.id) &&
      line &&
      typeof line.method_id === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(line.method_id) &&
      typeof line.method_title === "string" &&
      line.method_title.trim() === line.method_title &&
      line.method_title.length > 0 &&
      line.method_title.length <= 160 &&
      typeof instanceId === "string" &&
      /^\d{1,16}$/.test(instanceId) &&
      Number.isSafeInteger(shipping) &&
      shipping > 0 &&
      Number.isSafeInteger(total) &&
      total >= shipping &&
      minorUnits(line.total, 2) === shipping &&
      minorUnits(line.total_tax, 2) === 0 &&
      (line.taxes === undefined || (Array.isArray(line.taxes) && !line.taxes.length)) &&
      (line.meta_data === undefined || (Array.isArray(line.meta_data) && !line.meta_data.length));
    seen.add(order?.id);
    if (!valid) {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_shipping_order"] });
      continue;
    }
    const projected = {
      ...order,
      shipping_lines: [],
      shipping_total: "0",
      total: decimal(total - shipping),
    };
    const planner =
      order.customer_id === 0 ? planHistoricalGuestOrders : planHistoricalAccountOrders;
    const plan = planner({
      source: { ...source, orders: [projected] },
      mappings,
      sourceKey,
      accountOwners,
    });
    if (!plan.request) {
      diagnostics.push({ sourceId: order.id, errors: ["unsupported_historical_order"] });
      continue;
    }
    orders.push({
      ...plan.request.orders[0],
      account: plan.request.orders[0].account ?? null,
      shipping: {
        methodId: line.method_id,
        methodTitle: line.method_title,
        instanceId,
        amount: shipping,
      },
    });
  }
  return {
    referenceVersion: source.woocommerceVersion,
    canCutOver: false,
    diagnostics,
    request: diagnostics.length ? null : { sourceKey, orders, apply: false },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const report = planHistoricalShippingOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical shipping order inputs.\n");
    process.exitCode = 2;
  }
}

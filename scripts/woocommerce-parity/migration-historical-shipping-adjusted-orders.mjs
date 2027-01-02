import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalDiscountOrders } from "./migration-historical-discount-orders.mjs";
import { planHistoricalDiscountTaxOrders } from "./migration-historical-discount-tax-orders.mjs";
import { planHistoricalTaxOrders } from "./migration-historical-tax-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");

/** Plan one untaxed shipping charge with a coupon or exclusive line tax. */
export function planHistoricalShippingAdjustedOrders(input) {
  const { source } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100
  ) {
    throw new Error("Invalid historical shipping adjustment manifest.");
  }
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    try {
      const line =
        Array.isArray(order?.shipping_lines) && order.shipping_lines.length === 1
          ? order.shipping_lines[0]
          : null;
      const shipping = minorUnits(order?.shipping_total, 2);
      const total = minorUnits(order?.total, 2);
      const tax = minorUnits(order?.total_tax, 2);
      const discount = minorUnits(order?.discount_total, 2);
      const instanceId =
        Number.isSafeInteger(line?.instance_id) && line.instance_id >= 0
          ? String(line.instance_id)
          : line?.instance_id;
      if (
        !Number.isSafeInteger(order?.id) ||
        order.id < 1 ||
        seen.has(order.id) ||
        !line ||
        typeof line.method_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(line.method_id) ||
        typeof line.method_title !== "string" ||
        line.method_title.trim() !== line.method_title ||
        !line.method_title.length ||
        line.method_title.length > 160 ||
        typeof instanceId !== "string" ||
        !/^\d{1,16}$/.test(instanceId) ||
        !Number.isSafeInteger(shipping) ||
        shipping <= 0 ||
        !Number.isSafeInteger(total) ||
        total < shipping ||
        !Number.isSafeInteger(tax) ||
        !Number.isSafeInteger(discount) ||
        (tax <= 0 && discount <= 0) ||
        minorUnits(order.shipping_tax, 2) !== 0 ||
        minorUnits(line.total, 2) !== shipping ||
        minorUnits(line.total_tax, 2) !== 0 ||
        (line.taxes !== undefined && (!Array.isArray(line.taxes) || line.taxes.length)) ||
        (line.meta_data !== undefined && (!Array.isArray(line.meta_data) || line.meta_data.length))
      ) {
        throw new Error("Unsupported shipping adjustment.");
      }
      seen.add(order.id);
      const projected = {
        ...order,
        shipping_lines: [],
        shipping_total: "0",
        total: decimal(total - shipping),
      };
      const planner =
        discount > 0 && tax > 0
          ? planHistoricalDiscountTaxOrders
          : discount > 0
            ? planHistoricalDiscountOrders
            : planHistoricalTaxOrders;
      const plan = planner({ ...input, source: { ...source, orders: [projected] } });
      if (!plan.request) {
        throw new Error("Unsupported historical adjustment.");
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
    } catch {
      diagnostics.push({
        sourceId: order?.id ?? null,
        errors: ["unsupported_shipping_adjustment"],
      });
    }
  }
  return {
    referenceVersion: source.woocommerceVersion,
    canCutOver: false,
    diagnostics,
    request: diagnostics.length ? null : { sourceKey: input.sourceKey, orders, apply: false },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const report = planHistoricalShippingAdjustedOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical shipping adjustments.\n");
    process.exitCode = 2;
  }
}

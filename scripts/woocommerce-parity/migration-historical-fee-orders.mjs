import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";
import { planHistoricalShippingOrders } from "./migration-historical-shipping-orders.mjs";

const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");

/** Plan unpaid orders with positive, explicitly untaxed fee lines only. */
export function planHistoricalFeeOrders(input) {
  const { source } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100
  ) {
    throw new Error("Invalid historical fee manifest.");
  }
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    try {
      const total = minorUnits(order?.total, 2);
      const shipping = minorUnits(order?.shipping_total, 2);
      if (Number.isSafeInteger(shipping) && shipping > 0) {
        if (!Number.isSafeInteger(total) || total < shipping || seen.has(order.id)) {
          throw new Error("Invalid shipping fee order.");
        }
        const single = (projected) => ({ ...input, source: { ...source, orders: [projected] } });
        const feePlan = planHistoricalFeeOrders(
          single({
            ...order,
            shipping_lines: [],
            shipping_total: "0",
            total: decimal(total - shipping),
          }),
        );
        if (!feePlan.request) {
          throw new Error("Invalid fee allocation.");
        }
        const feeOrder = feePlan.request.orders[0];
        const feeTotal = feeOrder.fees.reduce((sum, fee) => sum + BigInt(fee.amount), 0n);
        if (feeTotal + BigInt(shipping) > BigInt(total)) {
          throw new Error("Invalid shipping fee total.");
        }
        const shippingPlan = planHistoricalShippingOrders(
          single({
            ...order,
            fee_lines: [],
            total: decimal(BigInt(total) - feeTotal),
          }),
        );
        if (!shippingPlan.request) {
          throw new Error("Invalid shipping allocation.");
        }
        seen.add(order.id);
        orders.push({ ...feeOrder, shipping: shippingPlan.request.orders[0].shipping });
        continue;
      }
      if (
        !Number.isSafeInteger(order?.id) ||
        order.id < 1 ||
        seen.has(order.id) ||
        !Array.isArray(order.fee_lines) ||
        !order.fee_lines.length ||
        order.fee_lines.length > 100 ||
        !Number.isSafeInteger(total) ||
        minorUnits(order.total_tax, 2) !== 0 ||
        minorUnits(order.shipping_total, 2) !== 0 ||
        minorUnits(order.discount_total, 2) !== 0
      ) {
        throw new Error("Unsupported fee order.");
      }
      const ids = new Set();
      let feeTotal = 0n;
      const fees = order.fee_lines.map((line) => {
        const id = String(line?.id);
        const amount = minorUnits(line?.total, 2);
        if (
          !/^\d{1,16}$/.test(id) ||
          ids.has(id) ||
          typeof line.name !== "string" ||
          !line.name.length ||
          line.name.trim() !== line.name ||
          line.name.length > 160 ||
          !Number.isSafeInteger(amount) ||
          amount <= 0 ||
          minorUnits(line.total_tax, 2) !== 0 ||
          line.tax_status !== "none" ||
          (line.taxes !== undefined && (!Array.isArray(line.taxes) || line.taxes.length)) ||
          (line.meta_data !== undefined &&
            (!Array.isArray(line.meta_data) || line.meta_data.length))
        ) {
          throw new Error("Unsupported fee line.");
        }
        ids.add(id);
        feeTotal += BigInt(amount);
        return { id, name: line.name, amount };
      });
      if (feeTotal > BigInt(total)) {
        throw new Error("Invalid fee total.");
      }
      const projected = { ...order, fee_lines: [], total: decimal(BigInt(total) - feeTotal) };
      const planner =
        order.customer_id === 0 ? planHistoricalGuestOrders : planHistoricalAccountOrders;
      const plan = planner({ ...input, source: { ...source, orders: [projected] } });
      if (!plan.request) {
        throw new Error("Unsupported underlying order.");
      }
      seen.add(order.id);
      orders.push({
        ...plan.request.orders[0],
        account: plan.request.orders[0].account ?? null,
        fees,
      });
    } catch {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_historical_fees"] });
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
    const report = planHistoricalFeeOrders(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical fees.\n");
    process.exitCode = 2;
  }
}

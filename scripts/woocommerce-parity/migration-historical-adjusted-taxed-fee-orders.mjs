import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalTaxedFeeOrders } from "./migration-historical-taxed-fee-orders.mjs";
import { planHistoricalTaxedShippingOrders } from "./migration-historical-taxed-shipping-orders.mjs";
import { planHistoricalShippingAdjustedOrders } from "./migration-historical-shipping-adjusted-orders.mjs";
import { planHistoricalShippingOrders } from "./migration-historical-shipping-orders.mjs";
import { planHistoricalDiscountTaxOrders } from "./migration-historical-discount-tax-orders.mjs";
import { planHistoricalDiscountOrders } from "./migration-historical-discount-orders.mjs";
import { planHistoricalTaxOrders } from "./migration-historical-tax-orders.mjs";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

function money(value) {
  const amount = minorUnits(value, 2);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Invalid amount.");
  }
  return BigInt(amount);
}
function decimal(amount) {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Invalid amount.");
  }
  return (amount / 100n).toString() + "." + (amount % 100n).toString().padStart(2, "0");
}

/** Reconcile fee taxes separately, then validate the remaining historical order. */
export function planHistoricalAdjustedTaxedFeeOrders(input) {
  const { source } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100
  ) {
    throw new Error("Invalid adjusted taxed fee manifest.");
  }
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    try {
      if (
        !Number.isSafeInteger(order?.id) ||
        order.id < 1 ||
        seen.has(order.id) ||
        !Array.isArray(order.fee_lines) ||
        !order.fee_lines.length ||
        order.fee_lines.length > 100 ||
        !Array.isArray(order.tax_lines) ||
        !order.tax_lines.length ||
        order.tax_lines.length > 100 ||
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500
      ) {
        throw new Error();
      }
      seen.add(order.id);
      const feeRates = new Map();
      let feeNet = 0n,
        feeTax = 0n;
      for (const fee of order.fee_lines) {
        feeNet += money(fee.total);
        if (!Array.isArray(fee.taxes) || !fee.taxes.length || fee.taxes.length > 100) {
          throw new Error();
        }
        let lineTax = 0n;
        for (const entry of fee.taxes) {
          const amount = money(entry.total);
          feeRates.set(entry.id, (feeRates.get(entry.id) ?? 0n) + amount);
          lineTax += amount;
        }
        if (lineTax !== money(fee.total_tax)) {
          throw new Error();
        }
        feeTax += lineTax;
      }
      const subtotal = order.line_items.reduce((sum, line) => sum + money(line.subtotal), 0n);
      const feeProjection = {
        ...order,
        shipping_lines: [],
        shipping_total: "0",
        shipping_tax: "0",
        coupon_lines: [],
        discount_total: "0",
        discount_tax: "0",
        line_items: order.line_items.map((line) => ({
          ...line,
          total: line.subtotal,
          taxes: [],
          total_tax: "0",
          subtotal_tax: "0",
        })),
        tax_lines: [...feeRates].map(([rate_id, amount]) => ({
          rate_id,
          tax_total: decimal(amount),
          shipping_tax_total: "0",
          compound: false,
        })),
        total_tax: decimal(feeTax),
        total: decimal(subtotal + feeNet + feeTax),
      };
      const feePlan = planHistoricalTaxedFeeOrders({
        ...input,
        source: { ...source, orders: [feeProjection] },
      });
      if (!feePlan.request) {
        throw new Error();
      }
      const observed = new Set();
      const taxLines = [];
      for (const line of order.tax_lines) {
        const remaining = money(line.tax_total) - (feeRates.get(line.rate_id) ?? 0n);
        const shippingTax = money(line.shipping_tax_total);
        if (line.compound !== false || observed.has(line.rate_id) || remaining < 0n) {
          throw new Error();
        }
        observed.add(line.rate_id);
        if (remaining > 0n || shippingTax > 0n) {
          taxLines.push({ ...line, tax_total: decimal(remaining) });
        }
      }
      if ([...feeRates.keys()].some((id) => !observed.has(id))) {
        throw new Error();
      }
      const projected = {
        ...order,
        fee_lines: [],
        tax_lines: taxLines,
        total: decimal(money(order.total) - feeNet - feeTax),
        total_tax: decimal(money(order.total_tax) - feeTax),
      };
      const shipping = money(projected.shipping_total);
      const shippingTax = money(projected.shipping_tax);
      const tax = money(projected.total_tax);
      const discount = money(projected.discount_total);
      const planner =
        shippingTax > 0n
          ? planHistoricalTaxedShippingOrders
          : shipping > 0n && (tax > 0n || discount > 0n)
            ? planHistoricalShippingAdjustedOrders
            : shipping > 0n
              ? planHistoricalShippingOrders
              : discount > 0n && tax > 0n
                ? planHistoricalDiscountTaxOrders
                : discount > 0n
                  ? planHistoricalDiscountOrders
                  : tax > 0n
                    ? planHistoricalTaxOrders
                    : order.customer_id === 0
                      ? planHistoricalGuestOrders
                      : planHistoricalAccountOrders;
      const plan = planner({ ...input, source: { ...source, orders: [projected] } });
      if (!plan.request) {
        throw new Error();
      }
      const result = plan.request.orders[0];
      orders.push({
        ...result,
        account: result.account ?? null,
        taxedFees: feePlan.request.orders[0].taxedFees,
      });
    } catch {
      diagnostics.push({
        sourceId: order?.id ?? null,
        errors: ["unsupported_adjusted_taxed_fees"],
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
      throw new Error();
    }
    const report = planHistoricalAdjustedTaxedFeeOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate adjusted historical taxed fees.\n");
    process.exitCode = 2;
  }
}

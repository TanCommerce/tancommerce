import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalDiscountOrders } from "./migration-historical-discount-orders.mjs";
import { planHistoricalTaxOrders } from "./migration-historical-tax-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");
function money(value) {
  const amount = minorUnits(value, 2);
  if (!Number.isSafeInteger(amount)) {
    throw new Error("Invalid amount.");
  }
  return BigInt(amount);
}

/** Reconcile one coupon and exclusive line tax, including the tax removed by the coupon. */
export function planHistoricalDiscountTaxOrders(input) {
  const { source } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100
  ) {
    throw new Error("Invalid source.");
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
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500 ||
        !Array.isArray(order.coupon_lines) ||
        order.coupon_lines.length !== 1 ||
        money(order.shipping_total) !== 0n ||
        money(order.shipping_tax) !== 0n ||
        !Array.isArray(order.shipping_lines) ||
        order.shipping_lines.length ||
        order.prices_include_tax !== false
      ) {
        throw new Error("Unsupported order.");
      }
      seen.add(order.id);
      let discountTax = 0n;
      let totalTax = 0n;
      const discountLines = [];
      const taxLines = [];
      for (const line of order.line_items) {
        if (!Array.isArray(line.taxes) || line.taxes.length > 100) {
          throw new Error("Invalid taxes.");
        }
        let original = 0n;
        let current = 0n;
        const seenRates = new Set();
        const taxes = line.taxes.map((entry) => {
          const subtotal = money(entry.subtotal);
          const total = money(entry.total);
          if (seenRates.has(entry.id) || subtotal < total || total <= 0n) {
            throw new Error("Invalid tax allocation.");
          }
          seenRates.add(entry.id);
          original += subtotal;
          current += total;
          return { ...entry, subtotal: entry.total };
        });
        if (money(line.subtotal_tax) !== original || money(line.total_tax) !== current) {
          throw new Error("Invalid line tax.");
        }
        discountTax += original - current;
        totalTax += current;
        discountLines.push({ ...line, taxes: [], subtotal_tax: "0", total_tax: "0" });
        // Only the tax planner's allocation is used. Original quantities remain in the discount plan.
        taxLines.push({
          ...line,
          quantity: 1,
          subtotal: line.total,
          subtotal_tax: line.total_tax,
          taxes,
        });
      }
      if (
        discountTax <= 0n ||
        totalTax <= 0n ||
        money(order.discount_tax) !== discountTax ||
        money(order.coupon_lines[0].discount_tax) !== discountTax ||
        money(order.total_tax) !== totalTax ||
        money(order.total) < totalTax
      ) {
        throw new Error("Invalid tax totals.");
      }
      const discountSource = {
        ...order,
        line_items: discountLines,
        tax_lines: [],
        total_tax: "0",
        discount_tax: "0",
        coupon_lines: [{ ...order.coupon_lines[0], discount_tax: "0" }],
        total: decimal(money(order.total) - totalTax),
      };
      const taxSource = {
        ...order,
        line_items: taxLines,
        coupon_lines: [],
        discount_total: "0",
        discount_tax: "0",
      };
      const discountPlan = planHistoricalDiscountOrders({
        ...input,
        source: { ...source, orders: [discountSource] },
      });
      const taxPlan = planHistoricalTaxOrders({
        ...input,
        source: { ...source, orders: [taxSource] },
      });
      if (!discountPlan.request || !taxPlan.request) {
        throw new Error("Unsupported allocations.");
      }
      orders.push({ ...discountPlan.request.orders[0], tax: taxPlan.request.orders[0].tax });
    } catch {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_discount_tax_order"] });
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
    const report = planHistoricalDiscountTaxOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical discount and tax inputs.\n");
    process.exitCode = 2;
  }
}

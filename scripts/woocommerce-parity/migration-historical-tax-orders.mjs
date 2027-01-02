import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const taxClass = (value) =>
  typeof value === "string" && (value === "" || /^[a-z0-9][a-z0-9_-]*$/.test(value));
const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");
function add(map, id, amount) {
  const total = (map.get(id) ?? 0n) + BigInt(amount);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Tax amount exceeds supported bounds.");
  }
  map.set(id, total);
}

/** Plan exclusive, untaxed-shipping orders with explicitly mapped line tax allocations. */
export function planHistoricalTaxOrders({
  source,
  mappings,
  sourceKey,
  accountOwners,
  taxRates,
  taxClasses,
}) {
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(taxRates) ||
    !Array.isArray(taxClasses)
  ) {
    throw new Error("Invalid tax migration manifest.");
  }
  const rates = new Map();
  const targetRates = new Set();
  for (const row of taxRates) {
    if (
      !positiveId(row?.sourceRateId) ||
      !key(row.targetRateId) ||
      rates.has(row.sourceRateId) ||
      targetRates.has(row.targetRateId)
    ) {
      throw new Error("Invalid or duplicate tax rate mapping.");
    }
    rates.set(row.sourceRateId, row.targetRateId);
    targetRates.add(row.targetRateId);
  }
  const classes = new Map();
  for (const row of taxClasses) {
    if (
      !key(row?.targetVariantId) ||
      typeof row.sourceTaxClass !== "string" ||
      !taxClass(row.targetTaxClass) ||
      classes.has(row.targetVariantId)
    ) {
      throw new Error("Invalid or duplicate tax class mapping.");
    }
    classes.set(row.targetVariantId, row);
  }
  const variants = new Map(
    (mappings?.variants ?? []).map((row) => [
      row.productId + ":" + row.variationId,
      row.targetVariantId,
    ]),
  );
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    try {
      if (
        !positiveId(order?.id) ||
        seen.has(order.id) ||
        order.prices_include_tax !== false ||
        minorUnits(order.shipping_total, 2) !== 0 ||
        minorUnits(order.shipping_tax, 2) !== 0 ||
        minorUnits(order.discount_total, 2) !== 0 ||
        minorUnits(order.discount_tax, 2) !== 0 ||
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500 ||
        !Array.isArray(order.tax_lines) ||
        !order.tax_lines.length ||
        order.tax_lines.length > 100
      ) {
        throw new Error("Unsupported order.");
      }
      seen.add(order.id);
      const expected = new Map();
      let totalTax = 0n;
      const lines = [];
      const projectedLines = [];
      for (const line of order.line_items) {
        const variantId = variants.get(line.product_id + ":" + line.variation_id);
        const mappedClass = classes.get(variantId);
        if (
          !variantId ||
          !mappedClass ||
          line.tax_class !== mappedClass.sourceTaxClass ||
          !Array.isArray(line.taxes) ||
          line.taxes.length > 100
        ) {
          throw new Error("Invalid tax line.");
        }
        const lineRates = new Set();
        let lineTax = 0n;
        const taxes = [];
        for (const entry of line.taxes) {
          const rateId = rates.get(entry?.id);
          const amount = minorUnits(entry?.total, 2);
          if (
            !rateId ||
            lineRates.has(entry.id) ||
            !Number.isSafeInteger(amount) ||
            amount <= 0 ||
            minorUnits(entry.subtotal, 2) !== amount
          ) {
            throw new Error("Invalid tax allocation.");
          }
          lineRates.add(entry.id);
          lineTax += BigInt(amount);
          add(expected, entry.id, amount);
          taxes.push({ rateId, amount });
        }
        if (
          lineTax > BigInt(Number.MAX_SAFE_INTEGER) ||
          minorUnits(line.total_tax, 2) !== Number(lineTax) ||
          minorUnits(line.subtotal_tax, 2) !== Number(lineTax)
        ) {
          throw new Error("Invalid line tax.");
        }
        totalTax += lineTax;
        lines.push({ variantId, taxClass: mappedClass.targetTaxClass, taxes });
        projectedLines.push({ ...line, taxes: [], total_tax: "0", subtotal_tax: "0" });
      }
      const observed = new Set();
      for (const line of order.tax_lines) {
        const amount = minorUnits(line?.tax_total, 2);
        if (
          !positiveId(line?.rate_id) ||
          observed.has(line.rate_id) ||
          !expected.has(line.rate_id) ||
          line.compound !== false ||
          minorUnits(line.shipping_tax_total, 2) !== 0 ||
          !Number.isSafeInteger(amount) ||
          BigInt(amount) !== expected.get(line.rate_id)
        ) {
          throw new Error("Invalid tax totals.");
        }
        observed.add(line.rate_id);
      }
      const total = minorUnits(order.total, 2);
      if (
        observed.size !== expected.size ||
        totalTax <= 0n ||
        totalTax > BigInt(Number.MAX_SAFE_INTEGER) ||
        minorUnits(order.total_tax, 2) !== Number(totalTax) ||
        !Number.isSafeInteger(total) ||
        BigInt(total) < totalTax
      ) {
        throw new Error("Invalid order tax total.");
      }
      const projected = {
        ...order,
        line_items: projectedLines,
        tax_lines: [],
        total_tax: "0",
        total: decimal(BigInt(total) - totalTax),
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
        throw new Error("Unsupported historical order.");
      }
      orders.push({
        ...plan.request.orders[0],
        account: plan.request.orders[0].account ?? null,
        tax: { lines },
      });
    } catch {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_tax_order"] });
    }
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
    const report = planHistoricalTaxOrders(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical tax order inputs.\n");
    process.exitCode = 2;
  }
}

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalShippingAdjustedOrders } from "./migration-historical-shipping-adjusted-orders.mjs";
import { planHistoricalShippingOrders } from "./migration-historical-shipping-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const taxClass = (value) =>
  typeof value === "string" && (value === "" || /^[a-z0-9][a-z0-9_-]*$/.test(value));
const money = (value) => {
  const amount = minorUnits(value, 2);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Invalid amount.");
  }
  return BigInt(amount);
};
const decimal = (amount) =>
  (amount / 100n).toString() + "." + (amount % 100n).toString().padStart(2, "0");

/** Reconcile exclusive shipping tax separately from product tax before projecting the order. */
export function planHistoricalTaxedShippingOrders(input) {
  const { source, taxRates, taxClasses, targetShippingTaxClass } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(taxRates) ||
    !Array.isArray(taxClasses) ||
    !taxClass(targetShippingTaxClass)
  ) {
    throw new Error("Invalid taxed shipping manifest.");
  }
  const rates = new Map();
  const targets = new Set();
  for (const row of taxRates) {
    if (
      !Number.isSafeInteger(row?.sourceRateId) ||
      row.sourceRateId < 1 ||
      !key(row.targetRateId) ||
      rates.has(row.sourceRateId) ||
      targets.has(row.targetRateId)
    ) {
      throw new Error("Invalid tax rate mapping.");
    }
    rates.set(row.sourceRateId, row.targetRateId);
    targets.add(row.targetRateId);
  }
  const classIds = new Set();
  for (const row of taxClasses) {
    if (
      !key(row?.targetVariantId) ||
      typeof row.sourceTaxClass !== "string" ||
      !taxClass(row.targetTaxClass) ||
      classIds.has(row.targetVariantId)
    ) {
      throw new Error("Invalid tax class mapping.");
    }
    classIds.add(row.targetVariantId);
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
        order.prices_include_tax !== false ||
        !Array.isArray(order.shipping_lines) ||
        order.shipping_lines.length !== 1 ||
        !Array.isArray(order.tax_lines) ||
        !order.tax_lines.length ||
        order.tax_lines.length > 100 ||
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500
      ) {
        throw new Error("Unsupported order.");
      }
      seen.add(order.id);
      const shipping = order.shipping_lines[0];
      if (!Array.isArray(shipping.taxes) || !shipping.taxes.length || shipping.taxes.length > 100) {
        throw new Error("Invalid shipping taxes.");
      }
      const shippingRates = new Map();
      let shippingTax = 0n;
      const taxes = shipping.taxes.map((entry) => {
        const rateId = rates.get(entry?.id);
        const amount = money(entry?.total);
        if (
          !rateId ||
          shippingRates.has(entry.id) ||
          amount <= 0n ||
          (entry.subtotal !== undefined && entry.subtotal !== "")
        ) {
          throw new Error("Invalid shipping tax allocation.");
        }
        shippingRates.set(entry.id, amount);
        shippingTax += amount;
        return { rateId, amount: Number(amount) };
      });
      if (
        shippingTax > BigInt(Number.MAX_SAFE_INTEGER) ||
        money(shipping.total_tax) !== shippingTax ||
        money(order.shipping_tax) !== shippingTax
      ) {
        throw new Error("Invalid shipping tax total.");
      }
      const observed = new Set();
      let lineTax = 0n;
      const taxLines = [];
      for (const line of order.tax_lines) {
        const amount = money(line?.tax_total);
        if (
          !rates.has(line?.rate_id) ||
          observed.has(line.rate_id) ||
          line.compound !== false ||
          (amount === 0n && !shippingRates.has(line.rate_id)) ||
          money(line.shipping_tax_total) !== (shippingRates.get(line.rate_id) ?? 0n)
        ) {
          throw new Error("Invalid order tax totals.");
        }
        observed.add(line.rate_id);
        lineTax += amount;
        if (amount > 0n) {
          taxLines.push({ ...line, shipping_tax_total: "0" });
        }
      }
      if (
        [...shippingRates.keys()].some((id) => !observed.has(id)) ||
        money(order.total_tax) !== lineTax + shippingTax ||
        money(order.total) < shippingTax
      ) {
        throw new Error("Invalid order tax total.");
      }
      const projected = {
        ...order,
        total: decimal(money(order.total) - shippingTax),
        total_tax: decimal(lineTax),
        shipping_tax: "0",
        tax_lines: taxLines,
        shipping_lines: [{ ...shipping, total_tax: "0", taxes: [] }],
      };
      const plan =
        lineTax > 0n || money(order.discount_total) > 0n
          ? planHistoricalShippingAdjustedOrders({
              ...input,
              source: { ...source, orders: [projected] },
            })
          : planHistoricalShippingOrders({ ...input, source: { ...source, orders: [projected] } });
      if (!plan.request) {
        throw new Error("Unsupported projected order.");
      }
      const result = plan.request.orders[0];
      if (!result.tax) {
        const classes = new Map(taxClasses.map((row) => [row.targetVariantId, row]));
        const variants = new Map(
          (input.mappings?.variants ?? []).map((row) => [
            row.productId + ":" + row.variationId,
            row.targetVariantId,
          ]),
        );
        const lines = order.line_items.map((line) => {
          const variantId = variants.get(line.product_id + ":" + line.variation_id);
          const mapped = classes.get(variantId);
          if (
            !mapped ||
            !taxClass(mapped.targetTaxClass) ||
            mapped.sourceTaxClass !== line.tax_class ||
            money(line.total_tax) !== 0n ||
            money(line.subtotal_tax) !== 0n ||
            !Array.isArray(line.taxes) ||
            line.taxes.length
          ) {
            throw new Error("Invalid untaxed product line.");
          }
          return { variantId, taxClass: mapped.targetTaxClass, taxes: [] };
        });
        result.tax = { lines };
      }
      result.tax.shipping = { taxClass: targetShippingTaxClass, taxes };
      orders.push({ ...result, account: result.account ?? null });
    } catch {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_taxed_shipping"] });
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
    const plan = planHistoricalTaxedShippingOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
    if (!plan.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical taxed shipping inputs.\n");
    process.exitCode = 2;
  }
}

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");
const canonicalClass = (value) =>
  typeof value === "string" && (value === "" || /^[a-z0-9][a-z0-9_-]*$/.test(value));
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

/** Plan exclusive fee-only tax, with independently mapped fee and product classes. */
export function planHistoricalTaxedFeeOrders(input) {
  const { source, taxRates, taxClasses, feeTaxClasses } = input ?? {};
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(taxRates) ||
    !Array.isArray(taxClasses) ||
    !Array.isArray(feeTaxClasses)
  ) {
    throw new Error("Invalid historical taxed fee manifest.");
  }
  const rates = new Map();
  const targetRates = new Set();
  for (const row of taxRates) {
    if (
      !Number.isSafeInteger(row?.sourceRateId) ||
      row.sourceRateId < 1 ||
      !key(row.targetRateId) ||
      rates.has(row.sourceRateId) ||
      targetRates.has(row.targetRateId)
    ) {
      throw new Error("Invalid rate mapping.");
    }
    rates.set(row.sourceRateId, row.targetRateId);
    targetRates.add(row.targetRateId);
  }
  const feeClasses = new Map();
  for (const row of feeTaxClasses) {
    if (
      typeof row?.sourceTaxClass !== "string" ||
      !canonicalClass(row.targetTaxClass) ||
      feeClasses.has(row.sourceTaxClass)
    ) {
      throw new Error("Invalid fee class mapping.");
    }
    feeClasses.set(row.sourceTaxClass, row.targetTaxClass);
  }
  const productClasses = new Map();
  for (const row of taxClasses) {
    if (
      !key(row?.targetVariantId) ||
      typeof row.sourceTaxClass !== "string" ||
      !canonicalClass(row.targetTaxClass) ||
      productClasses.has(row.targetVariantId)
    ) {
      throw new Error("Invalid product class mapping.");
    }
    productClasses.set(row.targetVariantId, row);
  }
  const variants = new Map(
    (input.mappings?.variants ?? []).map((row) => [
      row.productId + ":" + row.variationId,
      row.targetVariantId,
    ]),
  );
  const orders = [],
    diagnostics = [],
    seen = new Set();
  for (const order of source.orders) {
    try {
      if (
        !Number.isSafeInteger(order?.id) ||
        order.id < 1 ||
        seen.has(order.id) ||
        order.prices_include_tax !== false ||
        !Array.isArray(order.fee_lines) ||
        !order.fee_lines.length ||
        order.fee_lines.length > 100 ||
        !Array.isArray(order.tax_lines) ||
        !order.tax_lines.length ||
        order.tax_lines.length > 100 ||
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        minorUnits(order.shipping_total, 2) !== 0 ||
        minorUnits(order.shipping_tax, 2) !== 0 ||
        minorUnits(order.discount_total, 2) !== 0 ||
        minorUnits(order.discount_tax, 2) !== 0
      ) {
        throw new Error();
      }
      const expected = new Map(),
        ids = new Set();
      let net = 0n,
        tax = 0n;
      const fees = order.fee_lines.map((line) => {
        const id = String(line?.id),
          amount = minorUnits(line?.total, 2);
        const taxClass = feeClasses.get(line?.tax_class);
        if (
          !/^\d{1,16}$/.test(id) ||
          ids.has(id) ||
          typeof line.name !== "string" ||
          !line.name.length ||
          line.name.trim() !== line.name ||
          line.name.length > 160 ||
          line.tax_status !== "taxable" ||
          taxClass === undefined ||
          !Number.isSafeInteger(amount) ||
          amount <= 0 ||
          !Array.isArray(line.taxes) ||
          !line.taxes.length ||
          line.taxes.length > 100 ||
          (line.meta_data !== undefined &&
            (!Array.isArray(line.meta_data) || line.meta_data.length))
        ) {
          throw new Error();
        }
        ids.add(id);
        const used = new Set();
        let lineTax = 0n;
        const taxes = line.taxes.map((entry) => {
          const rateId = rates.get(entry?.id),
            value = minorUnits(entry?.total, 2);
          if (!rateId || used.has(entry.id) || !Number.isSafeInteger(value) || value <= 0) {
            throw new Error();
          }
          used.add(entry.id);
          lineTax += BigInt(value);
          expected.set(entry.id, (expected.get(entry.id) ?? 0n) + BigInt(value));
          return { rateId, amount: value };
        });
        if (lineTax !== BigInt(minorUnits(line.total_tax, 2) ?? -1)) {
          throw new Error();
        }
        net += BigInt(amount);
        tax += lineTax;
        return { id, name: line.name, amount, taxClass, taxes };
      });
      const observed = new Set();
      for (const line of order.tax_lines) {
        const amount = minorUnits(line.tax_total, 2);
        if (
          line.compound !== false ||
          observed.has(line.rate_id) ||
          !expected.has(line.rate_id) ||
          !Number.isSafeInteger(amount) ||
          BigInt(amount) !== expected.get(line.rate_id) ||
          minorUnits(line.shipping_tax_total, 2) !== 0
        ) {
          throw new Error();
        }
        observed.add(line.rate_id);
      }
      const total = minorUnits(order.total, 2);
      if (
        observed.size !== expected.size ||
        tax <= 0n ||
        tax > BigInt(Number.MAX_SAFE_INTEGER) ||
        minorUnits(order.total_tax, 2) !== Number(tax) ||
        !Number.isSafeInteger(total) ||
        BigInt(total) < net + tax
      ) {
        throw new Error();
      }
      const lines = order.line_items.map((line) => {
        const variantId = variants.get(line.product_id + ":" + line.variation_id);
        const mapping = productClasses.get(variantId);
        if (
          !mapping ||
          line.tax_class !== mapping.sourceTaxClass ||
          !Array.isArray(line.taxes) ||
          line.taxes.length ||
          minorUnits(line.total_tax, 2) !== 0 ||
          minorUnits(line.subtotal_tax, 2) !== 0
        ) {
          throw new Error();
        }
        return { variantId, taxClass: mapping.targetTaxClass };
      });
      const projected = {
        ...order,
        fee_lines: [],
        tax_lines: [],
        total_tax: "0",
        total: decimal(BigInt(total) - net - tax),
      };
      const planner =
        order.customer_id === 0 ? planHistoricalGuestOrders : planHistoricalAccountOrders;
      const plan = planner({ ...input, source: { ...source, orders: [projected] } });
      if (!plan.request) {
        throw new Error();
      }
      seen.add(order.id);
      orders.push({
        ...plan.request.orders[0],
        account: plan.request.orders[0].account ?? null,
        taxedFees: { fees, lines },
      });
    } catch {
      diagnostics.push({
        sourceId: order?.id ?? null,
        errors: ["unsupported_historical_taxed_fees"],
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
    const report = planHistoricalTaxedFeeOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical taxed fees.\n");
    process.exitCode = 2;
  }
}

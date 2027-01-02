import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { minorUnits } from "./migration-preview.mjs";
import { reconcileOrderFinancials } from "./reconcile-order-financials.mjs";

const currencies = new Set(["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR"]);
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const statuses = new Set(["pending", "processing", "on-hold", "completed", "cancelled", "failed"]);

function sourceId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function targetId(value) {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function mappings(input) {
  if (!Array.isArray(input?.variants) || !Array.isArray(input.customers)) {
    throw new Error("Expected explicit variant and customer mappings.");
  }
  const variants = new Map();
  const customers = new Map();
  const targetVariants = new Set();
  const targetCustomers = new Set();
  for (const row of input.variants) {
    if (
      !sourceId(row?.productId) ||
      !(row.variationId === 0 || sourceId(row.variationId)) ||
      !targetId(row.targetVariantId)
    ) {
      throw new Error("Invalid variant mapping.");
    }
    const key = `${row.productId}:${row.variationId}`;
    if (variants.has(key) || targetVariants.has(row.targetVariantId)) {
      throw new Error("Duplicate variant mapping.");
    }
    variants.set(key, row.targetVariantId);
    targetVariants.add(row.targetVariantId);
  }
  for (const row of input.customers) {
    if (
      !sourceId(row?.sourceId) ||
      !targetId(row.targetId) ||
      customers.has(row.sourceId) ||
      targetCustomers.has(row.targetId)
    ) {
      throw new Error("Invalid or duplicate customer mapping.");
    }
    customers.set(row.sourceId, row.targetId);
    targetCustomers.add(row.targetId);
  }
  return { variants, customers };
}

/** Plan bounded orders. Adjustments require independently supplied financial evidence. */
export function planWooOrders(snapshot, mapping, options = {}) {
  if (
    !supportedReferenceVersions.has(snapshot?.woocommerceVersion) ||
    !Array.isArray(snapshot.orders) ||
    snapshot.orders.length > 5000
  ) {
    throw new Error("Expected a bounded WooCommerce 11.4.1 or 11.4.2 order snapshot.");
  }
  const { variants, customers } = mappings(mapping);
  const hasFinancialEvidence = options.financialEvidence !== undefined;
  if (hasFinancialEvidence && snapshot.woocommerceVersion !== "11.4.1") {
    throw new Error(
      "Expected WooCommerce 11.4.1 financial evidence until that contract is reviewed.",
    );
  }
  if (hasFinancialEvidence) {
    const financials = reconcileOrderFinancials({
      source: snapshot,
      mappings: mapping,
      targets: options.financialEvidence,
    });
    if (!financials.matches) {
      return {
        referenceVersion: snapshot.woocommerceVersion,
        canCutOver: false,
        orders: null,
        diagnostics: snapshot.orders.map((order) => ({
          sourceOrderId: order?.id ?? null,
          errors: ["financial_evidence_mismatch"],
        })),
      };
    }
  }
  const counts = new Map();
  for (const order of snapshot.orders) {
    if (sourceId(order?.id)) {
      counts.set(order.id, (counts.get(order.id) ?? 0) + 1);
    }
  }
  const diagnostics = [];
  const orders = [];
  for (const order of snapshot.orders) {
    const errors = [];
    const id = sourceId(order?.id) ? order.id : null;
    if (id === null || counts.get(id) !== 1) {
      errors.push("invalid_or_duplicate_order_id");
    }
    if (!statuses.has(order?.status)) {
      errors.push("unsupported_status");
    }
    const currency = order?.currency;
    if (!currencies.has(currency) || snapshot.currencyDecimals?.[currency] !== 2) {
      errors.push("unsupported_currency");
    }
    const total = minorUnits(order?.total, 2);
    if (total === null) {
      errors.push("invalid_total");
    }
    for (const field of ["discount_total", "shipping_total", "total_tax"]) {
      if (!hasFinancialEvidence && minorUnits(order?.[field], 2) !== 0) {
        errors.push(`unsupported_${field}`);
      }
    }
    for (const field of ["refunds", "fee_lines", "shipping_lines", "coupon_lines"]) {
      if (
        !Array.isArray(order?.[field]) ||
        (order[field].length && (!hasFinancialEvidence || field === "refunds"))
      ) {
        errors.push(`unsupported_${field}`);
      }
    }
    const customerId = order?.customer_id === 0 ? null : customers.get(order?.customer_id);
    if (customerId === undefined) {
      errors.push("unknown_customer");
    }
    const items = [];
    let subtotal = 0n;
    if (
      !Array.isArray(order?.line_items) ||
      !order.line_items.length ||
      order.line_items.length > 500
    ) {
      errors.push("invalid_lines");
    } else {
      const seen = new Set();
      for (const line of order.line_items) {
        const variant = variants.get(`${line?.product_id}:${line?.variation_id}`);
        const quantity = line?.quantity;
        const lineTotal = minorUnits(line?.total, 2);
        const lineSubtotal = minorUnits(line?.subtotal, 2);
        if (
          !sourceId(line?.product_id) ||
          !(line.variation_id === 0 || sourceId(line.variation_id)) ||
          !variant ||
          seen.has(variant) ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          lineTotal === null ||
          lineSubtotal === null ||
          (!hasFinancialEvidence &&
            (lineSubtotal !== lineTotal ||
              minorUnits(line?.total_tax, 2) !== 0 ||
              minorUnits(line?.subtotal_tax, 2) !== 0)) ||
          lineSubtotal % quantity !== 0
        ) {
          errors.push("invalid_or_unmapped_line");
          continue;
        }
        seen.add(variant);
        subtotal += BigInt(lineSubtotal);
        items.push({ variantId: variant, quantity, unitAmount: lineSubtotal / quantity });
      }
    }
    if (!hasFinancialEvidence && total !== null && subtotal !== BigInt(total)) {
      errors.push("total_mismatch");
    }
    diagnostics.push({ sourceOrderId: id, errors: [...new Set(errors)] });
    if (!errors.length) {
      orders.push({
        sourceOrderId: id,
        sourceStatus: order.status,
        customerId,
        currency,
        total,
        items,
        ...(hasFinancialEvidence
          ? {
              financials: {
                subtotal: Number(subtotal),
                shipping: minorUnits(order.shipping_total, 2),
                discount: minorUnits(order.discount_total, 2),
                tax: minorUnits(order.total_tax, 2),
                fees: Number(
                  order.fee_lines.reduce((sum, fee) => sum + BigInt(minorUnits(fee.total, 2)), 0n),
                ),
              },
            }
          : null),
      });
    }
  }
  const blocked = diagnostics.some(({ errors }) => errors.length);
  return {
    referenceVersion: snapshot.woocommerceVersion,
    canCutOver: false,
    diagnostics,
    orders: blocked ? null : orders,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) {
      throw new Error("Expected two files.");
    }
    const [snapshot, mapping] = await Promise.all(
      process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path, "utf8"))),
    );
    const plan = planWooOrders(snapshot, mapping);
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
    if (plan.orders === null) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate the order snapshot or mappings.\n");
    process.exitCode = 2;
  }
}

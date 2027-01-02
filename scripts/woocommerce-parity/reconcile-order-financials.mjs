import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { minorUnits } from "./migration-preview.mjs";

const currencies = new Set(["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR"]);
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const sourceStatuses = new Set([
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "failed",
]);
const statuses = new Set(["pending", "on-hold", "processing", "paid", "fulfilled", "cancelled"]);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const amount = (value) => Number.isSafeInteger(value) && value >= 0;
const id = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const sum = (values) => {
  if (values.some((value) => !amount(value))) {
    throw new Error("Invalid amount.");
  }
  const total = values.reduce((result, value) => result + BigInt(value), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Amount exceeds supported range.");
  }
  return Number(total);
};
const money = (value) => {
  const result = minorUnits(value, 2);
  if (result === null) {
    throw new Error("Invalid money.");
  }
  return result;
};
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const sorted = (rows) => rows.map((row) => JSON.stringify(row)).sort();

/**
 * Compare exclusive-price Woo financial fields with host-authorized order evidence.
 * This does not verify payment capture, tax rate identities, ownership or refunds.
 */
export function reconcileOrderFinancials({ source, mappings, targets }) {
  if (
    !supportedReferenceVersions.has(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !Array.isArray(mappings?.orders) ||
    !Array.isArray(mappings?.variants) ||
    !Array.isArray(targets) ||
    [source.orders, mappings.orders, mappings.variants, targets].some((rows) => rows.length > 5000)
  ) {
    throw new Error("Invalid financial comparison inputs.");
  }
  const variants = new Map();
  const variantIds = new Set();
  for (const row of mappings.variants) {
    const key = row?.productId + ":" + row?.variationId;
    if (
      !positive(row?.productId) ||
      !(row.variationId === 0 || positive(row.variationId)) ||
      !id(row.targetVariantId) ||
      variants.has(key) ||
      variantIds.has(row.targetVariantId)
    ) {
      throw new Error("Invalid variant mapping.");
    }
    variants.set(key, row.targetVariantId);
    variantIds.add(row.targetVariantId);
  }
  const orders = new Map();
  const targetIds = new Set();
  for (const row of mappings.orders) {
    if (
      !positive(row?.sourceOrderId) ||
      orders.has(row.sourceOrderId) ||
      !id(row.targetOrderId) ||
      targetIds.has(row.targetOrderId) ||
      !statuses.has(row.expectedStatus) ||
      !sourceStatuses.has(row.sourceStatus)
    ) {
      throw new Error("Invalid order mapping.");
    }
    orders.set(row.sourceOrderId, row);
    targetIds.add(row.targetOrderId);
  }
  const actual = new Map();
  for (const row of targets) {
    if (!id(row?.orderId) || actual.has(row.orderId)) {
      throw new Error("Invalid target order.");
    }
    actual.set(row.orderId, row);
  }
  const sourceIds = new Set();
  const rows = [];
  for (const order of source.orders) {
    if (!positive(order?.id) || sourceIds.has(order.id)) {
      throw new Error("Invalid source order.");
    }
    sourceIds.add(order.id);
    const mapping = orders.get(order.id);
    const target = mapping && actual.get(mapping.targetOrderId);
    const differences = [];
    const check = (condition, code) => {
      if (!condition) {
        differences.push(code);
      }
    };
    try {
      check(Boolean(mapping && target), "missing_mapping_or_target");
      check(order.prices_include_tax === false, "unsupported_price_basis");
      check(
        mapping?.sourceStatus === order.status && target?.status === mapping?.expectedStatus,
        "status",
      );
      check(
        currencies.has(order.currency) &&
          source.currencyDecimals?.[order.currency] === 2 &&
          target?.currency === order.currency &&
          target?.pricing?.currency === order.currency,
        "currency",
      );
      check(Array.isArray(order.refunds) && !order.refunds.length, "refunds_unsupported");
      if (
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500 ||
        !Array.isArray(order.shipping_lines) ||
        order.shipping_lines.length > 100 ||
        !Array.isArray(order.fee_lines) ||
        order.fee_lines.length > 100 ||
        !Array.isArray(order.coupon_lines) ||
        order.coupon_lines.length > 100
      ) {
        throw new Error("Invalid order lines.");
      }
      const lines = new Map();
      for (const line of order.line_items) {
        const variantId = variants.get(line.product_id + ":" + line.variation_id);
        const subtotal = money(line.subtotal);
        const total = money(line.total);
        const subtotalTax = money(line.subtotal_tax);
        const tax = money(line.total_tax);
        if (
          !positive(line.product_id) ||
          !(line.variation_id === 0 || positive(line.variation_id)) ||
          !variantId ||
          lines.has(variantId) ||
          !positive(line.quantity) ||
          subtotal % line.quantity !== 0 ||
          total > subtotal ||
          tax > subtotalTax
        ) {
          throw new Error("Invalid line allocation.");
        }
        lines.set(variantId, {
          quantity: line.quantity,
          unitAmount: subtotal / line.quantity,
          subtotal,
          total,
          tax,
          discount: subtotal - total,
          discountTax: subtotalTax - tax,
        });
      }
      const shipping = sum(order.shipping_lines.map((line) => money(line.total)));
      const shippingTax = sum(order.shipping_lines.map((line) => money(line.total_tax)));
      const fees = order.fee_lines.map((line) => {
        if (typeof line.name !== "string" || !line.name.trim()) {
          throw new Error("Invalid fee.");
        }
        return {
          name: line.name.trim(),
          amount: money(line.total),
          taxAmount: money(line.total_tax),
        };
      });
      const values = [...lines.values()];
      const subtotal = sum(values.map((line) => line.subtotal));
      const discount = sum(values.map((line) => line.discount));
      const discountTax = sum(values.map((line) => line.discountTax));
      const tax = sum([
        ...values.map((line) => line.tax),
        shippingTax,
        ...fees.map((fee) => fee.taxAmount),
      ]);
      const total = sum([
        ...values.map((line) => line.total),
        shipping,
        shippingTax,
        ...fees.flatMap((fee) => [fee.amount, fee.taxAmount]),
        ...values.map((line) => line.tax),
      ]);
      check(
        money(order.discount_total) === discount &&
          money(order.discount_tax) === discountTax &&
          money(order.shipping_total) === shipping &&
          money(order.shipping_tax) === shippingTax &&
          money(order.total_tax) === tax &&
          money(order.total) === total,
        "source_totals",
      );
      check(
        sum(order.coupon_lines.map((line) => money(line.discount))) === discount &&
          sum(order.coupon_lines.map((line) => money(line.discount_tax))) === discountTax,
        "source_coupons",
      );
      const pricing = target?.pricing;
      const adjustments = pricing?.adjustments;
      check(
        target?.amount === total &&
          pricing?.payableAmount === total &&
          pricing?.subtotal === subtotal &&
          adjustments?.shipping === shipping &&
          adjustments?.discount === discount &&
          adjustments?.tax === tax,
        "target_totals",
      );
      const targetLines = new Map();
      if (!Array.isArray(target?.items) || target.items.length > 500) {
        throw new Error("Invalid target lines.");
      }
      for (const line of target.items) {
        if (!id(line?.variantId) || targetLines.has(line.variantId)) {
          throw new Error("Invalid target line.");
        }
        targetLines.set(line.variantId, line);
      }
      check(
        targetLines.size === lines.size &&
          [...lines].every(
            ([key, line]) =>
              targetLines.get(key)?.quantity === line.quantity &&
              targetLines.get(key)?.unitAmount === line.unitAmount,
          ),
        "target_items",
      );
      const targetFees = adjustments?.fees ?? [];
      check(
        Array.isArray(targetFees) &&
          equal(
            sorted(fees),
            sorted(targetFees.map(({ name, amount, taxAmount }) => ({ name, amount, taxAmount }))),
          ),
        "target_fees",
      );
      const coupon = pricing?.coupon;
      if (discount || coupon) {
        const discounts = new Map();
        for (const line of coupon?.lineDiscounts ?? []) {
          if (discounts.has(line.variantId) || !amount(line.amount)) {
            throw new Error("Invalid discount.");
          }
          discounts.set(line.variantId, line.amount);
        }
        check(
          coupon?.discount === discount &&
            discounts.size === lines.size &&
            [...lines].every(([key, line]) => discounts.get(key) === line.discount),
          "target_discounts",
        );
      }
      const breakdown = adjustments?.taxBreakdown;
      if (tax || breakdown) {
        const taxLines = new Map();
        for (const line of breakdown?.lines ?? []) {
          if (taxLines.has(line.variantId)) {
            throw new Error("Invalid tax allocation.");
          }
          taxLines.set(line.variantId, line.taxAmount);
        }
        check(
          breakdown?.priceBasis === "exclusive" &&
            breakdown?.taxAmount === tax &&
            breakdown?.shipping?.taxAmount === shippingTax &&
            taxLines.size === lines.size &&
            [...lines].every(([key, line]) => taxLines.get(key) === line.tax),
          "target_tax",
        );
      }
    } catch {
      differences.push("invalid_or_unsupported_financial_data");
    }
    rows.push({
      sourceOrderId: order.id,
      targetOrderId: mapping?.targetOrderId ?? null,
      differences: [...new Set(differences)],
    });
  }
  const extraTargetIds = [...actual.keys()].filter((key) => !targetIds.has(key));
  const extraMappings = [...orders.keys()].filter((key) => !sourceIds.has(key));
  return {
    referenceVersion: source.woocommerceVersion,
    scope: "exclusive-order-financial-fields",
    canCutOver: false,
    matches:
      rows.length > 0 &&
      rows.every((row) => !row.differences.length) &&
      !extraTargetIds.length &&
      !extraMappings.length,
    rows,
    extraTargetIds,
    extraMappings,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const report = reconcileOrderFinancials(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate order financial inputs.\n");
    process.exitCode = 2;
  }
}

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const normalizeCode = (value) =>
  typeof value === "string" ? value.normalize("NFKC").trim().toUpperCase() : "";
const validCode = (value) => value.length > 0 && value.length <= 64 && !/[\p{Cc}]/u.test(value);
const decimal = (minor) =>
  (BigInt(minor) / 100n).toString() + "." + (BigInt(minor) % 100n).toString().padStart(2, "0");

/** Plan one verified historical coupon with exact per-line allocations. */
export function planHistoricalDiscountOrders({
  source,
  mappings,
  sourceKey,
  accountOwners,
  couponRules,
}) {
  if (
    !["11.4.1", "11.4.2"].includes(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(couponRules)
  ) {
    throw new Error("Invalid discount migration manifest.");
  }
  const rules = new Map();
  for (const rule of couponRules) {
    const code = normalizeCode(rule?.sourceCode);
    if (
      !validCode(code) ||
      rules.has(code) ||
      rule.targetCode !== code ||
      !["percent", "fixed_product", "fixed_cart"].includes(rule.discountType) ||
      !Number.isSafeInteger(rule.ruleRevision) ||
      rule.ruleRevision < 1 ||
      rule.freeShipping !== false
    ) {
      throw new Error("Invalid or duplicate historical coupon mapping.");
    }
    rules.set(code, rule);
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
        minorUnits(order.discount_tax, 2) !== 0 ||
        minorUnits(order.shipping_total, 2) !== 0 ||
        minorUnits(order.shipping_tax, 2) !== 0 ||
        !Array.isArray(order.coupon_lines) ||
        order.coupon_lines.length !== 1 ||
        !Array.isArray(order.line_items) ||
        !order.line_items.length ||
        order.line_items.length > 500
      ) {
        throw new Error("Unsupported order.");
      }
      seen.add(order.id);
      const coupon = order.coupon_lines[0];
      const rule = rules.get(normalizeCode(coupon?.code));
      const discount = minorUnits(order.discount_total, 2);
      const total = minorUnits(order.total, 2);
      if (
        !rule ||
        !Number.isSafeInteger(discount) ||
        discount <= 0 ||
        !Number.isSafeInteger(total) ||
        minorUnits(coupon.discount, 2) !== discount ||
        minorUnits(coupon.discount_tax, 2) !== 0 ||
        (coupon.meta_data !== undefined &&
          (!Array.isArray(coupon.meta_data) || coupon.meta_data.length))
      ) {
        throw new Error("Invalid coupon.");
      }
      const variants = new Map(
        (mappings?.variants ?? []).map((row) => [
          row.productId + ":" + row.variationId,
          row.targetVariantId,
        ]),
      );
      const lineDiscounts = [];
      let allocated = 0n;
      const projectedLines = order.line_items.map((line) => {
        const variantId = variants.get(line.product_id + ":" + line.variation_id);
        const subtotal = minorUnits(line.subtotal, 2);
        const net = minorUnits(line.total, 2);
        if (
          !variantId ||
          !Number.isSafeInteger(subtotal) ||
          !Number.isSafeInteger(net) ||
          net > subtotal
        ) {
          throw new Error("Invalid line discount.");
        }
        const amount = subtotal - net;
        allocated += BigInt(amount);
        lineDiscounts.push({ variantId, amount });
        return { ...line, total: line.subtotal };
      });
      if (
        allocated !== BigInt(discount) ||
        BigInt(total) + allocated > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error("Invalid discount totals.");
      }
      const projected = {
        ...order,
        line_items: projectedLines,
        coupon_lines: [],
        discount_total: "0",
        total: decimal(BigInt(total) + allocated),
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
        discount: {
          code: rule.targetCode,
          discountType: rule.discountType,
          ruleRevision: rule.ruleRevision,
          lineDiscounts,
        },
      });
    } catch {
      diagnostics.push({ sourceId: order?.id ?? null, errors: ["unsupported_discount_order"] });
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
    const report = planHistoricalDiscountOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical discount order inputs.\n");
    process.exitCode = 2;
  }
}

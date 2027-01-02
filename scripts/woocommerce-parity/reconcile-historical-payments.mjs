import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";
import {
  planHistoricalTaxedFeeRefundedOrders,
  planHistoricalUntaxedFeeRefundedOrders,
  planHistoricalAdjustedRefundedOrders,
  planHistoricalRefundedOrders,
  planHistoricalShippingRefundedOrders,
  planHistoricalShippingAdjustedRefundedOrders,
} from "./migration-historical-refunded-orders.mjs";

/** Select the bounded historical planner for the supplied evidence. */
export function planHistoricalOrderEvidence(manifest) {
  return manifest?.refundObservations !== undefined
    ? manifest?.source?.orders?.some((order) =>
        order.fee_lines?.some((fee) => fee.tax_status === "taxable"),
      )
      ? planHistoricalTaxedFeeRefundedOrders(manifest)
      : manifest?.source?.orders?.some((order) => order.fee_lines?.length)
        ? planHistoricalUntaxedFeeRefundedOrders(manifest)
        : manifest?.source?.orders?.some((order) => Number(order.shipping_total) > 0)
          ? manifest?.source?.orders?.some(
              (order) => Number(order.discount_total) > 0 || Number(order.total_tax) > 0,
            )
            ? planHistoricalShippingAdjustedRefundedOrders(manifest)
            : planHistoricalShippingRefundedOrders(manifest)
          : manifest?.source?.orders?.some(
                (order) => Number(order.discount_total) > 0 || Number(order.total_tax) > 0,
              )
            ? planHistoricalAdjustedRefundedOrders(manifest)
            : planHistoricalRefundedOrders(manifest)
    : planHistoricalPaidOrders(manifest);
}

/** Compare independently reviewed capture observations with authorized target evidence. */
export function reconcileHistoricalPayments({ manifest, mappings, targets }) {
  const plan = planHistoricalOrderEvidence(manifest);
  if (
    !plan.request ||
    !Array.isArray(mappings) ||
    !Array.isArray(targets) ||
    mappings.length > 100 ||
    targets.length > 100
  ) {
    throw new Error("Invalid comparison inputs.");
  }
  const bySource = new Map();
  const byTarget = new Map();
  const evidence = new Map();
  for (const row of mappings) {
    if (
      !Number.isSafeInteger(row?.sourceOrderId) ||
      typeof row.targetOrderId !== "string" ||
      !row.targetOrderId ||
      bySource.has(row.sourceOrderId) ||
      byTarget.has(row.targetOrderId)
    ) {
      throw new Error("Invalid order mapping.");
    }
    bySource.set(row.sourceOrderId, row.targetOrderId);
    byTarget.set(row.targetOrderId, row.sourceOrderId);
  }
  for (const row of targets) {
    if (typeof row?.orderId !== "string" || !row.orderId || evidence.has(row.orderId)) {
      throw new Error("Invalid target evidence.");
    }
    evidence.set(row.orderId, row);
  }
  const rows = plan.request.orders.map((order) => {
    const targetOrderId = bySource.get(order.sourceId) ?? null;
    const target = evidence.get(targetOrderId);
    const differences = [];
    if (!target) {
      differences.push("missing_target");
    } else {
      const expectedStatus = order.refund
        ? order.refund.amount === order.payment.capturedAmount
          ? "refunded"
          : "partially_refunded"
        : "paid";
      if (target.status !== expectedStatus || target.paymentStatus !== expectedStatus) {
        differences.push("status");
      }
      if (target.currency !== order.currency || target.amount !== order.payment.capturedAmount) {
        differences.push("amount_or_currency");
      }
      if (
        target.paidAt !== order.payment.paidAt ||
        !isDeepStrictEqual(target.historicalPayment, order.payment)
      ) {
        differences.push("payment_evidence");
      }
      if (order.refund && !isDeepStrictEqual(target.historicalRefund, order.refund)) {
        differences.push("refund_evidence");
      }
      if (order.shipping && !isDeepStrictEqual(target.historicalShipping, order.shipping)) {
        differences.push("shipping_evidence");
      }
      if (order.fees) {
        const fees = target.pricing?.adjustments?.fees?.map(
          ({ id, name, amount, taxable, taxAmount, taxes }) => ({
            id,
            name,
            amount,
            taxable,
            taxAmount,
            taxes,
          }),
        );
        const expected = order.fees.map((fee) => ({
          ...fee,
          taxable: false,
          taxAmount: 0,
          taxes: [],
        }));
        if (!isDeepStrictEqual(fees, expected)) {
          differences.push("fee_evidence");
        }
      }
      if (order.taxedFees) {
        const fees = target.pricing?.adjustments?.fees?.map(
          ({ id, name, amount, taxClass, taxes }) => ({ id, name, amount, taxClass, taxes }),
        );
        if (!isDeepStrictEqual(fees, order.taxedFees.fees)) {
          differences.push("fee_tax_evidence");
        }
        const classes = target.pricing?.adjustments?.taxBreakdown?.lines?.map(
          ({ variantId, taxClass }) => ({ variantId, taxClass }),
        );
        if (!isDeepStrictEqual(classes, order.taxedFees.lines)) {
          differences.push("fee_product_class_evidence");
        }
      }
      if (order.tax) {
        const lines = target.pricing?.adjustments?.taxBreakdown?.lines?.map(
          ({ variantId, taxClass, taxes }) => ({ variantId, taxClass, taxes }),
        );
        if (!isDeepStrictEqual(lines, order.tax.lines)) {
          differences.push("tax_evidence");
        }
        if (order.tax.shipping) {
          const shipping = target.pricing?.adjustments?.taxBreakdown?.shipping;
          if (
            !isDeepStrictEqual(
              { taxClass: shipping?.taxClass, taxes: shipping?.taxes },
              order.tax.shipping,
            )
          ) {
            differences.push("shipping_tax_evidence");
          }
        }
      }
      if (order.discount) {
        const coupon = target.pricing?.coupon;
        const { code, discountType, ruleRevision, lineDiscounts } = coupon ?? {};
        if (
          !isDeepStrictEqual({ code, discountType, ruleRevision, lineDiscounts }, order.discount)
        ) {
          differences.push("coupon_evidence");
        }
      }
    }
    return { sourceOrderId: order.sourceId, targetOrderId, differences };
  });
  const expected = new Set(plan.request.orders.map((order) => order.sourceId));
  const extraMappings = [...bySource.keys()].filter((id) => !expected.has(id));
  const extraTargets = [...evidence.keys()].filter((id) => !byTarget.has(id));
  const matched = rows.filter((row) => !row.differences.length).length;
  return {
    referenceVersion: manifest.source.woocommerceVersion,
    matches: matched === rows.length && !extraMappings.length && !extraTargets.length,
    matched,
    rows,
    extraMappings,
    extraTargets,
    canCutOver: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const result = reconcileHistoricalPayments(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to compare historical payment evidence.\n");
    process.exitCode = 2;
  }
}

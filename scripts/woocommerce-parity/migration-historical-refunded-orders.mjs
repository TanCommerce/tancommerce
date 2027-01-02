import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";

const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const id = (value) => Number.isSafeInteger(value) && value > 0;
function timestamp(value, woo = false) {
  if (typeof value !== "string") {
    return null;
  }
  const text = woo && !value.endsWith("Z") ? value + "Z" : value;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(text)) {
    return null;
  }
  const time = Date.parse(text);
  if (!Number.isFinite(time)) {
    return null;
  }
  const canonical = new Date(time).toISOString();
  return canonical === (text.includes(".") ? text : text.replace("Z", ".000Z")) ? canonical : null;
}

/** Plan one amount-only, independently confirmed refund per unadjusted captured order. */
export function planHistoricalRefundedOrders(input) {
  return planRefundedOrders(input, "none");
}

/** Plan one amount-only refund on an order with one untaxed shipping charge. */
export function planHistoricalShippingRefundedOrders(input) {
  return planRefundedOrders(input, "shipping");
}

/** Plan one amount-only refund with exclusive line tax or one coupon. */
export function planHistoricalAdjustedRefundedOrders(input) {
  return planRefundedOrders(input, "adjusted");
}

/** Plan an amount-only refund with untaxed shipping and a coupon or line tax. */
export function planHistoricalShippingAdjustedRefundedOrders(input) {
  return planRefundedOrders(input, "shipping_adjusted");
}

/** Plan one amount-only refund with exclusive historical fee taxes. */
export function planHistoricalTaxedFeeRefundedOrders(input) {
  return planRefundedOrders(input, "taxed_fees");
}

/** Plan one amount-only refund with positive untaxed historical fees. */
export function planHistoricalUntaxedFeeRefundedOrders(input) {
  return planRefundedOrders(input, "untaxed_fees");
}

function planRefundedOrders(input, adjustment) {
  const { source, refundObservations } = input ?? {};
  if (
    !supportedReferenceVersions.has(source?.woocommerceVersion) ||
    (source.woocommerceVersion === "11.4.2" && adjustment !== "none") ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(source.refunds) ||
    source.refunds.length !== source.orders.length ||
    !Array.isArray(refundObservations) ||
    refundObservations.length !== source.orders.length
  ) {
    throw new Error("Invalid historical refund manifest.");
  }
  const sourceRefunds = new Map();
  const observations = new Map();
  const refundIds = new Set();
  const references = new Set();
  for (const row of source.refunds) {
    if (
      !id(row?.orderId) ||
      sourceRefunds.has(row.orderId) ||
      !id(row.data?.id) ||
      refundIds.has(row.data.id)
    ) {
      throw new Error("Invalid source refund.");
    }
    sourceRefunds.set(row.orderId, row.data);
    refundIds.add(row.data.id);
  }
  for (const row of refundObservations) {
    const reference = JSON.stringify([row?.provider, row?.reference]);
    if (
      !id(row?.sourceOrderId) ||
      observations.has(row.sourceOrderId) ||
      !id(row.sourceRefundId) ||
      !key(row.provider) ||
      !key(row.reference) ||
      !key(row.evidenceRef) ||
      !id(row.amount) ||
      !/^[A-Z]{3}$/.test(row.currency ?? "") ||
      row.status !== "succeeded" ||
      timestamp(row.refundedAt) !== row.refundedAt ||
      typeof row.refundedAt !== "string" ||
      timestamp(row.observedAt) !== row.observedAt ||
      typeof row.observedAt !== "string" ||
      row.observedAt < row.refundedAt ||
      references.has(reference)
    ) {
      throw new Error("Invalid or duplicate refund observation.");
    }
    observations.set(row.sourceOrderId, row);
    references.add(reference);
  }
  const orders = [];
  const refunds = [];
  const seen = new Set();
  for (const order of source.orders) {
    const refund = sourceRefunds.get(order?.id);
    const observation = observations.get(order?.id);
    const total = minorUnits(order?.total, 2);
    const payment = input.payments?.find((row) => row.sourceOrderId === order?.id);
    if (
      !id(order?.id) ||
      seen.has(order.id) ||
      !refund ||
      !observation ||
      !payment ||
      !Array.isArray(order.refunds) ||
      order.refunds.length !== 1 ||
      order.refunds[0]?.id !== refund.id ||
      observation.sourceRefundId !== refund.id ||
      observation.provider !== payment.provider ||
      observation.reference === payment.reference ||
      observation.currency !== order.currency ||
      minorUnits(refund.amount, 2) !== observation.amount ||
      (order.refunds[0].total !== undefined &&
        (typeof order.refunds[0].total !== "string" ||
          minorUnits(order.refunds[0].total.replace(/^-/, ""), 2) !== observation.amount)) ||
      !Array.isArray(refund.line_items) ||
      refund.line_items.length ||
      (refund.reason !== undefined && refund.reason !== "") ||
      (refund.meta_data !== undefined &&
        (!Array.isArray(refund.meta_data) || refund.meta_data.length)) ||
      timestamp(refund.date_created_gmt, true) !== observation.refundedAt ||
      observation.refundedAt < payment.paidAt ||
      !Number.isSafeInteger(total) ||
      observation.amount > total ||
      order.status !== (observation.amount === total ? "refunded" : "processing") ||
      (["taxed_fees", "untaxed_fees"].includes(adjustment)
        ? !Array.isArray(order.fee_lines) || !order.fee_lines.length
        : false) ||
      (["taxed_fees", "untaxed_fees"].includes(adjustment)
        ? false
        : ["shipping", "shipping_adjusted"].includes(adjustment)
          ? !Number.isSafeInteger(minorUnits(order.shipping_total, 2)) ||
            minorUnits(order.shipping_total, 2) <= 0
          : minorUnits(order.shipping_total, 2) !== 0) ||
      (["taxed_fees", "untaxed_fees"].includes(adjustment)
        ? false
        : ["adjusted", "shipping_adjusted"].includes(adjustment)
          ? !["discount_total", "total_tax"].some((field) => minorUnits(order[field], 2) > 0)
          : ["discount_total", "total_tax"].some((field) => minorUnits(order[field], 2) !== 0))
    ) {
      throw new Error("Unsupported or unverified historical refund.");
    }
    seen.add(order.id);
    orders.push({ ...order, status: "processing", refunds: [] });
    const { sourceRefundId, reference, evidenceRef, refundedAt, observedAt, amount, currency } =
      observation;
    refunds.push({
      sourceOrderId: order.id,
      refund: { sourceRefundId, reference, evidenceRef, refundedAt, observedAt, amount, currency },
    });
  }
  const paid = planHistoricalPaidOrders({ ...input, source: { ...source, orders } });
  if (
    !paid.request ||
    (adjustment === "taxed_fees" && paid.request.orders.some((order) => !order.taxedFees)) ||
    (adjustment === "untaxed_fees" && paid.request.orders.some((order) => !order.fees))
  ) {
    throw new Error("Unsupported historical paid order.");
  }
  const byOrder = new Map(refunds.map((row) => [row.sourceOrderId, row.refund]));
  return {
    referenceVersion: source.woocommerceVersion,
    canCutOver: false,
    request: {
      ...paid.request,
      orders: paid.request.orders.map((order) => ({
        ...order,
        refund: byOrder.get(order.sourceId),
      })),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const result = planHistoricalRefundedOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch {
    process.stderr.write("Unable to validate historical refund inputs.\n");
    process.exitCode = 1;
  }
}

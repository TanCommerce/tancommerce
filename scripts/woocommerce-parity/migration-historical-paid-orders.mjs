import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  planHistoricalAccountOrders,
  planHistoricalGuestOrders,
} from "./migration-historical-guest-orders.mjs";
import { planHistoricalAdjustedTaxedFeeOrders } from "./migration-historical-adjusted-taxed-fee-orders.mjs";
import { planHistoricalFeeOrders } from "./migration-historical-fee-orders.mjs";
import { minorUnits } from "./migration-preview.mjs";
import { planHistoricalShippingOrders } from "./migration-historical-shipping-orders.mjs";
import { planHistoricalTaxOrders } from "./migration-historical-tax-orders.mjs";
import { planHistoricalDiscountOrders } from "./migration-historical-discount-orders.mjs";
import { planHistoricalDiscountTaxOrders } from "./migration-historical-discount-tax-orders.mjs";
import { planHistoricalShippingAdjustedOrders } from "./migration-historical-shipping-adjusted-orders.mjs";
import { planHistoricalTaxedShippingOrders } from "./migration-historical-taxed-shipping-orders.mjs";

const opaque = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
function instant(value, woo = false) {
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

/** Plan fully captured, unadjusted processing orders using independently observed payments. */
export function planHistoricalPaidOrders(input) {
  const { source, payments } = input ?? {};
  if (
    !supportedReferenceVersions.has(source?.woocommerceVersion) ||
    !Array.isArray(source.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(payments) ||
    payments.length > 100
  ) {
    throw new Error("Invalid historical payment manifest.");
  }
  const observations = new Map();
  const references = new Set();
  for (const row of payments) {
    if (
      !Number.isSafeInteger(row?.sourceOrderId) ||
      row.sourceOrderId < 1 ||
      observations.has(row.sourceOrderId) ||
      !opaque(row.provider) ||
      !opaque(row.reference) ||
      !opaque(row.sourceMethod) ||
      !opaque(row.sourceTransactionId) ||
      !opaque(row.evidenceRef) ||
      typeof row.paidAt !== "string" ||
      typeof row.observedAt !== "string" ||
      instant(row.paidAt) !== row.paidAt ||
      instant(row.observedAt) !== row.observedAt ||
      Date.parse(row.observedAt) < Date.parse(row.paidAt) ||
      !Number.isSafeInteger(row.capturedAmount) ||
      row.capturedAmount <= 0 ||
      typeof row.currency !== "string" ||
      !/^[A-Z]{3}$/.test(row.currency) ||
      row.status !== "captured" ||
      references.has(JSON.stringify([row.provider, row.reference]))
    ) {
      throw new Error("Invalid or duplicate payment observation.");
    }
    observations.set(row.sourceOrderId, row);
    references.add(JSON.stringify([row.provider, row.reference]));
  }
  const orders = [];
  const diagnostics = [];
  const seen = new Set();
  for (const order of source.orders) {
    try {
      const payment = observations.get(order?.id);
      const paidAt = instant(order?.date_paid_gmt, true);
      const total = minorUnits(order?.total, 2);
      if (
        !Number.isSafeInteger(order?.id) ||
        seen.has(order.id) ||
        order.status !== "processing" ||
        !payment ||
        !paidAt ||
        paidAt !== payment.paidAt ||
        payment.currency !== order.currency ||
        payment.capturedAmount !== total ||
        order.payment_method !== payment.sourceMethod ||
        order.transaction_id !== payment.sourceTransactionId ||
        !instant(order.date_paid, true)
      ) {
        throw new Error("Payment evidence mismatch.");
      }
      seen.add(order.id);
      const projected = {
        ...order,
        status: "pending",
        date_paid: null,
        date_paid_gmt: null,
        transaction_id: "",
        payment_method: "",
        payment_method_title: "",
      };
      const planner =
        order.customer_id === 0 ? planHistoricalGuestOrders : planHistoricalAccountOrders;
      const projectedInput = { ...input, source: { ...source, orders: [projected] } };
      const shipping = minorUnits(order.shipping_total, 2);
      const tax = minorUnits(order.total_tax, 2);
      const discount = minorUnits(order.discount_total, 2);
      const shippingTax = minorUnits(order.shipping_tax, 2);
      const plan =
        order.fee_lines?.length && tax > 0
          ? planHistoricalAdjustedTaxedFeeOrders(projectedInput)
          : order.fee_lines?.length
            ? planHistoricalFeeOrders(projectedInput)
            : shippingTax > 0
              ? planHistoricalTaxedShippingOrders(projectedInput)
              : shipping > 0 && (discount > 0 || tax > 0)
                ? planHistoricalShippingAdjustedOrders(projectedInput)
                : discount > 0 && tax > 0
                  ? planHistoricalDiscountTaxOrders(projectedInput)
                  : discount > 0
                    ? planHistoricalDiscountOrders(projectedInput)
                    : tax > 0
                      ? planHistoricalTaxOrders(projectedInput)
                      : shipping > 0
                        ? planHistoricalShippingOrders(projectedInput)
                        : planner(projectedInput);
      if (!plan.request || paidAt < plan.request.orders[0].placedAt) {
        throw new Error("Unsupported order.");
      }
      const {
        provider,
        reference,
        sourceMethod,
        sourceTransactionId,
        paidAt: capturedAt,
        observedAt,
        evidenceRef,
        capturedAmount,
        currency,
      } = payment;
      orders.push({
        ...plan.request.orders[0],
        account: plan.request.orders[0].account ?? null,
        payment: {
          provider,
          reference,
          sourceMethod,
          sourceTransactionId,
          paidAt: capturedAt,
          observedAt,
          evidenceRef,
          capturedAmount,
          currency,
        },
      });
    } catch {
      diagnostics.push({
        sourceId: order?.id ?? null,
        errors: ["unsupported_or_unverified_paid_order"],
      });
    }
  }
  if ([...observations.keys()].some((id) => !seen.has(id))) {
    diagnostics.push({ sourceId: null, errors: ["unmatched_payment_observation"] });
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
    const report = planHistoricalPaidOrders(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical paid order inputs.\n");
    process.exitCode = 2;
  }
}

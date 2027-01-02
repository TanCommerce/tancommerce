import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalOrderEvidence } from "./reconcile-historical-payments.mjs";
import { minorUnits } from "./migration-preview.mjs";

function groupFor(order) {
  if (order.fee_lines?.some((fee) => fee.tax_status === "taxable")) {
    return "taxed_fees";
  }
  if (order.fee_lines?.length) {
    return "untaxed_fees";
  }
  const shipping = minorUnits(order?.shipping_total, 2);
  const discount = minorUnits(order?.discount_total, 2);
  const tax = minorUnits(order?.total_tax, 2);
  if ([shipping, discount, tax].some((amount) => amount === null)) {
    throw new Error("Invalid historical adjustment.");
  }
  return shipping > 0
    ? discount > 0 || tax > 0
      ? "shipping_adjusted"
      : "shipping"
    : discount > 0 || tax > 0
      ? "adjusted"
      : "unadjusted";
}

/** Plan each supported refund shape while enforcing uniqueness across the entire batch. */
export function planHistoricalRefundGroups(manifest) {
  const { source, payments, refundObservations } = manifest ?? {};
  if (
    !Array.isArray(source?.orders) ||
    !source.orders.length ||
    source.orders.length > 100 ||
    !Array.isArray(source.refunds) ||
    !Array.isArray(payments) ||
    !Array.isArray(refundObservations) ||
    source.refunds.length !== source.orders.length ||
    payments.length !== source.orders.length ||
    refundObservations.length !== source.orders.length
  ) {
    throw new Error("Invalid historical refund batch.");
  }
  const ids = new Set();
  const groups = new Map();
  for (const order of source.orders) {
    if (!Number.isSafeInteger(order?.id) || order.id < 1 || ids.has(order.id)) {
      throw new Error("Invalid historical order identity.");
    }
    ids.add(order.id);
    const kind = groupFor(order);
    const group = groups.get(kind) ?? [];
    group.push(order);
    groups.set(kind, group);
  }
  const refundIds = new Set();
  const refundOrders = new Set();
  for (const refund of source.refunds) {
    if (
      !ids.has(refund?.orderId) ||
      refundOrders.has(refund.orderId) ||
      !Number.isSafeInteger(refund.data?.id) ||
      refundIds.has(refund.data.id)
    ) {
      throw new Error("Invalid historical refund identity.");
    }
    refundOrders.add(refund.orderId);
    refundIds.add(refund.data.id);
  }
  const references = new Set();
  for (const observations of [payments, refundObservations]) {
    const seen = new Set();
    for (const observation of observations) {
      const reference = JSON.stringify([observation?.provider, observation?.reference]);
      if (
        !ids.has(observation?.sourceOrderId) ||
        seen.has(observation.sourceOrderId) ||
        references.has(reference)
      ) {
        throw new Error("Duplicate or unmatched historical payment or refund.");
      }
      seen.add(observation.sourceOrderId);
      references.add(reference);
    }
  }
  const plans = [];
  for (const [kind, orders] of groups) {
    const selected = new Set(orders.map((order) => order.id));
    const subset = {
      ...manifest,
      source: {
        ...source,
        orders,
        refunds: source.refunds.filter((row) => selected.has(row.orderId)),
      },
      payments: payments.filter((row) => selected.has(row.sourceOrderId)),
      refundObservations: refundObservations.filter((row) => selected.has(row.sourceOrderId)),
    };
    const plan = planHistoricalOrderEvidence(subset);
    if (!plan.request || plan.request.orders.some((order) => !order.refund)) {
      throw new Error("Unsupported historical refund group.");
    }
    plans.push({ kind, manifest: subset, plan });
  }
  return plans;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [path, ...extra] = process.argv.slice(2);
    if (!path || extra.length || (await stat(path)).size > 32 * 1024 * 1024) {
      throw new Error("Invalid manifest path or size.");
    }
    const manifest = JSON.parse(await readFile(path, "utf8"));
    const groups = planHistoricalRefundGroups(manifest);
    process.stdout.write(
      JSON.stringify(
        {
          referenceVersion: manifest.source.woocommerceVersion,
          canCutOver: false,
          groups: groups.map(({ kind, plan }) => ({ kind, request: plan.request })),
        },
        null,
        2,
      ) + "\n",
    );
  } catch {
    process.stderr.write("Unable to validate historical refund groups.\n");
    process.exitCode = 1;
  }
}

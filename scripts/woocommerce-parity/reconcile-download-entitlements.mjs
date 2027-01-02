import { planWooDownloadEntitlements } from "./migration-download-entitlements.mjs";

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const stable = (value) => {
  if (Array.isArray(value)) {
    return value.map(stable);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stable(value[key])]),
  );
};
const same = (left, right) => JSON.stringify(stable(left)) === JSON.stringify(stable(right));
const toMinorUnits = (value, decimals) => {
  if (
    typeof value !== "string" ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 6 ||
    !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
  ) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) {
    return null;
  }
  const amount = Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, "0") || 0);
  return Number.isSafeInteger(amount) ? amount : null;
};
const uniqueMap = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    const id = key(row);
    if (id === undefined || map.has(id)) {
      return null;
    }
    map.set(id, row);
  }
  return map;
};
const normalizeSnapshot = (snapshot) =>
  Array.isArray(snapshot)
    ? snapshot
        .map((line) => ({
          productId: line?.productId,
          variantId: line?.variantId,
          quantity: line?.quantity,
          files: Array.isArray(line?.files)
            ? [...line.files].sort((left, right) =>
                String(left?.assetId).localeCompare(String(right?.assetId)),
              )
            : line?.files,
          downloadLimit: line?.downloadLimit,
          expiryDays: line?.expiryDays,
        }))
        .sort((left, right) =>
          `${left.productId}\0${left.variantId}`.localeCompare(
            `${right.productId}\0${right.variantId}`,
          ),
        )
    : snapshot;

/** Compare a reviewed historical permission plan with independently observed target records. */
export function reconcileWooDownloadEntitlements(input) {
  if (
    !isRecord(input) ||
    !isRecord(input.manifest) ||
    !Array.isArray(input.orderMappings) ||
    !Array.isArray(input.customerMappings) ||
    !Array.isArray(input.sourceOrders) ||
    !Array.isArray(input.targetOrders) ||
    !Array.isArray(input.targetOrderBindings) ||
    !Array.isArray(input.targetGrants) ||
    !isRecord(input.currencyDecimals)
  ) {
    throw new Error("Invalid historical download reconciliation input.");
  }

  const plan = planWooDownloadEntitlements(input.manifest);
  const orderMappings = uniqueMap(input.orderMappings, (row) => row?.sourceOrderId);
  const customerMappings = uniqueMap(input.customerMappings, (row) => row?.sourceId);
  const sourceOrders = uniqueMap(input.sourceOrders, (row) => row?.id);
  const targetOrders = uniqueMap(input.targetOrders, (row) => row?.orderId);
  const orderBindings = uniqueMap(input.targetOrderBindings, (row) => row?.sourceOrderId);
  const reasons = [];

  if (!orderMappings || !customerMappings || !sourceOrders || !targetOrders || !orderBindings) {
    return {
      referenceVersion: plan.referenceVersion,
      matches: false,
      counts: { sourceOrders: input.manifest.orders.length, sourceGrants: plan.grants.length },
      reasons: ["duplicate_or_missing_observation_identity"],
      canCutOver: false,
    };
  }

  for (const expected of input.manifest.orders) {
    const mapping = orderMappings.get(expected.sourceOrderId);
    const sourceOrder = sourceOrders.get(expected.sourceOrderId);
    const targetOrder = targetOrders.get(expected.targetOrderId);
    const binding = orderBindings.get(expected.sourceOrderId);
    const customer = customerMappings.get(expected.sourceCustomerId);
    const sourceAmount = sourceOrder
      ? toMinorUnits(sourceOrder.total, input.currencyDecimals[sourceOrder.currency])
      : null;
    if (
      !mapping ||
      mapping.targetOrderId !== expected.targetOrderId ||
      mapping.sourceStatus !== sourceOrder?.status ||
      !sourceOrder ||
      sourceOrder.customer_id !== expected.sourceCustomerId ||
      sourceAmount !== expected.amount ||
      !targetOrder ||
      targetOrder.currency !== sourceOrder.currency ||
      targetOrder.status !== expected.status ||
      targetOrder.paymentStatus !== expected.paymentStatus ||
      targetOrder.amount !== expected.amount ||
      (targetOrder.refundedAmount ?? 0) !== (expected.refundedAmount ?? 0) ||
      !binding ||
      binding.targetOrderId !== expected.targetOrderId ||
      binding.targetCustomerId !== customer?.targetId ||
      binding.evidenceRef !== expected.ownerEvidenceRef
    ) {
      reasons.push("order_ownership_or_financial_mismatch");
    }
  }

  const expectedGrantIds = new Set(plan.grants.map((grant) => grant.id));
  const targetOrderIds = new Set(input.manifest.orders.map((row) => row.targetOrderId));
  const observedGrants = input.targetGrants.filter((row) => targetOrderIds.has(row?.doc?.order));
  if (
    input.targetGrants.some(
      (row, index) =>
        input.targetGrants.findIndex((candidate) => candidate?.id === row?.id) !== index,
    )
  ) {
    reasons.push("duplicate_grant_identity");
  }
  if (observedGrants.length !== expectedGrantIds.size) {
    reasons.push("grant_count_mismatch");
  }
  const seenGrantIds = new Set();
  for (const expected of plan.grants) {
    const matches = observedGrants.filter((row) => row?.id === expected.id);
    const doc = matches[0]?.doc;
    if (
      matches.length !== 1 ||
      seenGrantIds.has(expected.id) ||
      !isRecord(doc) ||
      (doc.revokedAt !== null && doc.revokedAt !== undefined) ||
      !same(
        {
          order: doc.order,
          productId: doc.productId,
          variantId: doc.variantId,
          assetId: doc.assetId,
          fileName: doc.fileName,
          ...(doc.expiresAt ? { expiresAt: doc.expiresAt } : null),
          downloadLimit: doc.downloadLimit,
          downloadCount: doc.downloadCount,
          published: doc.published,
        },
        expected.data,
      )
    ) {
      reasons.push("grant_mismatch");
    }
    seenGrantIds.add(expected.id);
  }

  const snapshots = new Map(input.targetOrders.map((row) => [row?.orderId, row?.downloadSnapshot]));
  for (const expected of plan.orderSnapshots) {
    if (
      !same(
        normalizeSnapshot(snapshots.get(expected.orderId)),
        normalizeSnapshot(expected.downloadSnapshot),
      )
    ) {
      reasons.push("order_snapshot_mismatch");
    }
  }

  return {
    referenceVersion: plan.referenceVersion,
    matches: reasons.length === 0,
    counts: {
      sourceOrders: input.manifest.orders.length,
      sourceGrants: plan.grants.length,
      observedGrants: observedGrants.length,
      orderSnapshots: plan.orderSnapshots.length,
    },
    reasons: [...new Set(reasons)],
    canCutOver: false,
  };
}

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);

const sourceStatuses = new Set([
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "failed",
]);
const statuses = new Set([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);

function id(value) {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function amount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function lines(items, target) {
  if (!Array.isArray(items) || !items.length || items.length > 500) {
    return null;
  }
  const result = new Map();
  for (const item of items) {
    if (
      !id(item?.variantId) ||
      result.has(item.variantId) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      !amount(item.unitAmount) ||
      (target && item.refundedQuantity !== 0)
    ) {
      return null;
    }
    result.set(item.variantId, [item.quantity, item.unitAmount]);
  }
  return result;
}

/** Compare a bounded plan with staff operation responses and explicit identity mappings. */
export function reconcileOrders(plan, mappings, targets) {
  if (
    !supportedReferenceVersions.has(plan?.referenceVersion) ||
    !Array.isArray(plan.orders) ||
    !plan.orders.length ||
    !Array.isArray(plan.diagnostics) ||
    plan.diagnostics.length !== plan.orders.length ||
    plan.diagnostics.some((row) => !Array.isArray(row?.errors) || row.errors.length) ||
    !Array.isArray(mappings) ||
    !Array.isArray(targets) ||
    [plan.orders, mappings, targets].some((rows) => rows.length > 5000)
  ) {
    throw new Error("Invalid or blocked order reconciliation input.");
  }
  const source = new Map();
  const mapped = new Map();
  const targetIds = new Set();
  const actual = new Map();
  for (const order of plan.orders) {
    if (
      !Number.isSafeInteger(order?.sourceOrderId) ||
      order.sourceOrderId < 1 ||
      source.has(order.sourceOrderId) ||
      !amount(order.total) ||
      typeof order.currency !== "string" ||
      !/^[A-Z]{3}$/.test(order.currency) ||
      !sourceStatuses.has(order.sourceStatus) ||
      !lines(order.items, false)
    ) {
      throw new Error("Invalid or duplicate planned order.");
    }
    const sum = order.items.reduce(
      (total, item) => total + BigInt(item.quantity) * BigInt(item.unitAmount),
      0n,
    );
    let expected = sum;
    if (order.financials !== undefined) {
      const fields = order.financials;
      if (
        !fields ||
        !["subtotal", "shipping", "discount", "tax", "fees"].every((key) => amount(fields[key])) ||
        BigInt(fields.subtotal) !== sum ||
        fields.discount > fields.subtotal
      ) {
        throw new Error("Invalid planned financial adjustments.");
      }
      expected +=
        BigInt(fields.shipping) +
        BigInt(fields.tax) +
        BigInt(fields.fees) -
        BigInt(fields.discount);
    }
    if (expected !== BigInt(order.total)) {
      throw new Error("Inconsistent planned order total.");
    }
    source.set(order.sourceOrderId, order);
  }
  const diagnosticIds = new Set(plan.diagnostics.map((row) => row.sourceOrderId));
  if (
    diagnosticIds.size !== source.size ||
    [...source.keys()].some((key) => !diagnosticIds.has(key))
  ) {
    throw new Error("Inconsistent plan diagnostics.");
  }
  for (const mapping of mappings) {
    if (
      !source.has(mapping?.sourceOrderId) ||
      mapped.has(mapping.sourceOrderId) ||
      !id(mapping.targetOrderId) ||
      targetIds.has(mapping.targetOrderId) ||
      !statuses.has(mapping.expectedStatus) ||
      mapping.sourceStatus !== source.get(mapping.sourceOrderId).sourceStatus
    ) {
      throw new Error("Invalid or duplicate order mapping.");
    }
    mapped.set(mapping.sourceOrderId, mapping);
    targetIds.add(mapping.targetOrderId);
  }
  for (const order of targets) {
    if (!id(order?.orderId) || actual.has(order.orderId)) {
      throw new Error("Invalid or duplicate target order.");
    }
    actual.set(order.orderId, order);
  }
  const rows = [];
  const totals = new Map();
  for (const [sourceOrderId, order] of source) {
    const mapping = mapped.get(sourceOrderId);
    const target = mapping && actual.get(mapping.targetOrderId);
    const differences = [];
    const total = totals.get(order.currency) ?? { planned: 0n, matched: 0n };
    total.planned += BigInt(order.total);
    if (!mapping) {
      differences.push("missing_mapping");
    } else if (!target) {
      differences.push("missing_target");
    } else {
      if (target.currency !== order.currency) {
        differences.push("currency");
      }
      if (target.amount !== order.total) {
        differences.push("amount");
      }
      if (target.status !== mapping.expectedStatus) {
        differences.push("status");
      }
      if (target.refundedAmount !== 0) {
        differences.push("refunds");
      }
      const expectedLines = lines(order.items, false);
      const actualLines = lines(target.items, true);
      if (
        !actualLines ||
        actualLines.size !== expectedLines.size ||
        [...expectedLines].some(([key, value]) => {
          const found = actualLines.get(key);
          return !found || found[0] !== value[0] || found[1] !== value[1];
        })
      ) {
        differences.push("lines");
      }
    }
    if (!differences.length) {
      total.matched += BigInt(order.total);
    }
    totals.set(order.currency, total);
    rows.push({ sourceOrderId, targetOrderId: mapping?.targetOrderId ?? null, differences });
  }
  const extraTargetIds = [...actual.keys()].filter((key) => !targetIds.has(key));
  return {
    referenceVersion: plan.referenceVersion,
    canCutOver: false,
    matched: rows.filter((row) => !row.differences.length).length,
    rows,
    extraTargetIds,
    totals: Object.fromEntries(
      [...totals].map(([currency, total]) => [
        currency,
        { planned: String(total.planned), matched: String(total.matched) },
      ]),
    ),
    matches: rows.every((row) => !row.differences.length) && !extraTargetIds.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5) {
      throw new Error("Expected three files.");
    }
    const inputs = await Promise.all(
      process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path, "utf8"))),
    );
    const result = reconcileOrders(...inputs);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate the order reconciliation inputs.\n");
    process.exitCode = 2;
  }
}

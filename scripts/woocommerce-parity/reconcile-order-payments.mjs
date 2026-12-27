import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { reconcileOrders } from "./reconcile-orders.mjs";

const statuses = new Set(["unpaid", "authorized", "paid", "failed", "no_payment_required"]);
const kinds = new Set(["provider", "manual_offline", "no_payment"]);

function validObservation(row) {
  return (
    Number.isSafeInteger(row?.sourceOrderId) &&
    row.sourceOrderId > 0 &&
    statuses.has(row.status) &&
    kinds.has(row.kind) &&
    typeof row.reference === "string" &&
    /^[A-Za-z0-9_.:-]{1,128}$/.test(row.reference) &&
    typeof row.observedAt === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.observedAt) &&
    Number.isFinite(Date.parse(row.observedAt)) &&
    new Date(row.observedAt).toISOString() === row.observedAt &&
    typeof row.currency === "string" &&
    /^[A-Z]{3}$/.test(row.currency) &&
    Number.isSafeInteger(row.capturedAmount) &&
    row.capturedAmount >= 0
  );
}

/** Compare explicit, independently collected payment observations with staff order reads. */
export function reconcileOrderPayments(plan, mappings, targets, observations) {
  const orders = reconcileOrders(plan, mappings, targets);
  if (!Array.isArray(observations) || observations.length > 5000) {
    throw new Error("Invalid payment observations.");
  }
  const sourceIds = new Set(plan.orders.map((order) => order.sourceOrderId));
  const bySource = new Map();
  const references = new Set();
  for (const row of observations) {
    if (
      !validObservation(row) ||
      !sourceIds.has(row.sourceOrderId) ||
      bySource.has(row.sourceOrderId) ||
      references.has(`${row.kind}:${row.reference}`)
    ) {
      throw new Error("Invalid or duplicate payment observation.");
    }
    bySource.set(row.sourceOrderId, row);
    references.add(`${row.kind}:${row.reference}`);
  }
  const source = new Map(plan.orders.map((order) => [order.sourceOrderId, order]));
  const target = new Map(targets.map((order) => [order.orderId, order]));
  const rows = orders.rows.map((row) => {
    const observation = bySource.get(row.sourceOrderId);
    const order = source.get(row.sourceOrderId);
    const actual = target.get(row.targetOrderId);
    const differences = [...row.differences];
    if (!observation) {
      differences.push("missing_payment_observation");
    } else {
      if (observation.currency !== order.currency) {
        differences.push("payment_currency");
      }
      const expectedCaptured = observation.status === "paid" ? order.total : 0;
      if (
        observation.capturedAmount !== expectedCaptured ||
        (observation.status === "paid" && order.total === 0) ||
        (observation.status === "no_payment_required" && order.total !== 0) ||
        (observation.kind === "no_payment") !== (observation.status === "no_payment_required")
      ) {
        differences.push("unsupported_payment_observation");
      }
      if (!actual || actual.paymentStatus !== observation.status) {
        differences.push("payment_status");
      }
    }
    return { ...row, differences };
  });
  return {
    referenceVersion: orders.referenceVersion,
    canCutOver: false,
    matched: rows.filter((row) => !row.differences.length).length,
    rows,
    extraTargetIds: orders.extraTargetIds,
    matches: rows.every((row) => !row.differences.length) && !orders.extraTargetIds.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 6) {
      throw new Error("Expected four files.");
    }
    const inputs = await Promise.all(
      process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path, "utf8"))),
    );
    const result = reconcileOrderPayments(...inputs);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate the order payment reconciliation inputs.\n");
    process.exitCode = 2;
  }
}

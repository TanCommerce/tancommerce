import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { planHistoricalRefundGroups } from "./migration-historical-refund-groups.mjs";
import { reconcileHistoricalPayments } from "./reconcile-historical-payments.mjs";
import { reconcileRefunds } from "./reconcile-refunds.mjs";

function itemMap(items, requireUnrefunded) {
  if (!Array.isArray(items) || !items.length || items.length > 500) {
    return null;
  }
  const result = new Map();
  for (const item of items) {
    if (
      typeof item?.variantId !== "string" ||
      !item.variantId ||
      result.has(item.variantId) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      !Number.isSafeInteger(item.unitAmount) ||
      item.unitAmount < 0 ||
      (requireUnrefunded && item.refundedQuantity !== 0)
    ) {
      return null;
    }
    result.set(item.variantId, [item.quantity, item.unitAmount]);
  }
  return result;
}

/** Compare amount-only historical refunds with both authorized staff reads. */
export function reconcileHistoricalRefunds({ manifest, mappings, targets }) {
  if (
    !Array.isArray(manifest?.refundObservations) ||
    !Array.isArray(mappings) ||
    !Array.isArray(targets?.orders) ||
    !Array.isArray(targets.migrationEvidence) ||
    [mappings, targets.orders, targets.migrationEvidence].some((rows) => rows.length > 100)
  ) {
    throw new Error("Invalid historical refund comparison.");
  }
  const groups = planHistoricalRefundGroups(manifest);
  const refunds = reconcileRefunds(manifest.source, mappings, targets.orders);
  const mappedTargetIds = new Set(mappings.map((row) => row.targetOrderId));
  const evidenceIds = new Set(targets.migrationEvidence.map((row) => row?.orderId));
  if (
    evidenceIds.size !== targets.migrationEvidence.length ||
    [...evidenceIds].some((id) => !mappedTargetIds.has(id))
  ) {
    throw new Error("Duplicate or unrelated historical evidence.");
  }
  const paymentReports = groups.map(({ manifest: subset }) => {
    const ids = new Set(subset.source.orders.map((order) => order.id));
    const groupMappings = mappings.filter((row) => ids.has(row.sourceOrderId));
    const targetIds = new Set(groupMappings.map((row) => row.targetOrderId));
    return reconcileHistoricalPayments({
      manifest: subset,
      mappings: groupMappings,
      targets: targets.migrationEvidence.filter((row) => targetIds.has(row.orderId)),
    });
  });
  const payments = {
    matches: paymentReports.every((report) => report.matches),
    rows: paymentReports.flatMap((report) => report.rows),
  };
  const actual = new Map(targets.orders.map((order) => [order.orderId, order]));
  const evidence = new Map(targets.migrationEvidence.map((order) => [order.orderId, order]));
  const mapped = new Map(mappings.map((row) => [row.sourceOrderId, row]));
  const rows = groups
    .flatMap(({ plan }) => plan.request.orders)
    .map((order) => {
      const mapping = mapped.get(order.sourceId);
      const target = actual.get(mapping?.targetOrderId);
      const migration = evidence.get(mapping?.targetOrderId);
      const differences = [];
      const expectedStatus =
        order.refund.amount === order.payment.capturedAmount ? "refunded" : "partially_refunded";
      if (!target || !migration || !mapping) {
        differences.push("missing_target");
      } else {
        if (
          target.status !== expectedStatus ||
          target.paymentStatus !== expectedStatus ||
          target.currency !== order.currency ||
          target.amount !== order.payment.capturedAmount
        ) {
          differences.push("order_status_or_amount");
        }
        const expectedItems = itemMap(order.items, false);
        const targetItems = itemMap(target.items, true);
        const migrationItems = itemMap(migration.items, false);
        if (
          !expectedItems ||
          !targetItems ||
          !migrationItems ||
          !isDeepStrictEqual(expectedItems, targetItems) ||
          !isDeepStrictEqual(expectedItems, migrationItems)
        ) {
          differences.push("order_items");
        }
        const history = target.refundHistory;
        if (
          !Array.isArray(history) ||
          history.length !== 1 ||
          history[0]?.method !== "historical" ||
          history[0].requestId !== mapping.refunds?.[0]?.targetRequestId ||
          history[0].amount !== order.refund.amount ||
          history[0].refundedAt !== Date.parse(order.refund.refundedAt) ||
          mapping.refunds?.[0]?.sourceRefundId !== order.refund.sourceRefundId
        ) {
          differences.push("refund_ledger");
        }
      }
      if (
        payments.rows.find((row) => row.sourceOrderId === order.sourceId)?.differences.length !== 0
      ) {
        differences.push("migration_evidence");
      }
      if (
        refunds.rows.find((row) => row.sourceOrderId === order.sourceId)?.differences.length !== 0
      ) {
        differences.push("refund_history");
      }
      return {
        sourceOrderId: order.sourceId,
        targetOrderId: mapping?.targetOrderId ?? null,
        differences,
      };
    });
  return {
    referenceVersion: manifest.source.woocommerceVersion,
    matches: payments.matches && refunds.matches && rows.every((row) => !row.differences.length),
    matched: rows.filter((row) => !row.differences.length).length,
    rows,
    canCutOver: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const result = reconcileHistoricalRefunds(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical refund evidence.\n");
    process.exitCode = 2;
  }
}

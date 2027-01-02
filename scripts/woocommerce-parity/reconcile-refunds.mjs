import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { minorUnits } from "./migration-preview.mjs";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);

function positiveId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function targetId(value) {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function amount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Compare historical refund amounts with authorized staff order reads. No refund is issued. */
export function reconcileRefunds(snapshot, mappings, targets) {
  if (
    !supportedReferenceVersions.has(snapshot?.woocommerceVersion) ||
    !Array.isArray(snapshot.orders) ||
    !Array.isArray(snapshot.refunds) ||
    !snapshot.currencyDecimals ||
    typeof snapshot.currencyDecimals !== "object" ||
    !Array.isArray(mappings) ||
    !Array.isArray(targets) ||
    [snapshot.orders, snapshot.refunds, mappings, targets].some((rows) => rows.length > 5000)
  ) {
    throw new Error("Expected bounded Woo refund and target order inputs.");
  }
  const decimals = new Map(Object.entries(snapshot.currencyDecimals));
  for (const [currency, digits] of decimals) {
    if (!/^[A-Z]{3}$/.test(currency) || !Number.isInteger(digits) || digits < 0 || digits > 6) {
      throw new Error("Invalid currency precision.");
    }
  }
  const orders = new Map();
  for (const order of snapshot.orders) {
    if (
      !positiveId(order?.id) ||
      orders.has(order.id) ||
      !decimals.has(order.currency) ||
      !Array.isArray(order.refunds)
    ) {
      throw new Error("Invalid or duplicate source order.");
    }
    const total = minorUnits(order.total, decimals.get(order.currency));
    if (
      total === null ||
      order.refunds.some((refund) => !positiveId(refund?.id)) ||
      new Set(order.refunds.map((refund) => refund.id)).size !== order.refunds.length
    ) {
      throw new Error("Invalid source order total or refund references.");
    }
    orders.set(order.id, {
      currency: order.currency,
      total,
      refs: new Set(order.refunds.map((refund) => refund.id)),
    });
  }
  const refunds = new Map();
  const sums = new Map();
  for (const row of snapshot.refunds) {
    const order = orders.get(row?.orderId);
    const id = row?.data?.id;
    if (!order || !positiveId(id) || refunds.has(id) || !order.refs.has(id)) {
      throw new Error("Invalid or duplicate source refund.");
    }
    const value = minorUnits(row.data.amount, decimals.get(order.currency));
    if (value === null || value === 0) {
      throw new Error("Invalid source refund amount.");
    }
    const sum = (sums.get(row.orderId) ?? 0n) + BigInt(value);
    if (sum > BigInt(order.total)) {
      throw new Error("Source refunds exceed the order total.");
    }
    sums.set(row.orderId, sum);
    refunds.set(id, { orderId: row.orderId, amount: value });
  }
  for (const [orderId, order] of orders) {
    if ([...order.refs].some((id) => refunds.get(id)?.orderId !== orderId)) {
      throw new Error("A referenced source refund is missing.");
    }
  }
  if (!refunds.size) {
    throw new Error("No historical refunds to reconcile.");
  }
  const orderMappings = new Map();
  const refundMappings = new Map();
  const mappedTargets = new Set();
  for (const mapping of mappings) {
    if (
      !orders.has(mapping?.sourceOrderId) ||
      !sums.has(mapping.sourceOrderId) ||
      orderMappings.has(mapping.sourceOrderId) ||
      !targetId(mapping.targetOrderId) ||
      mappedTargets.has(mapping.targetOrderId) ||
      !Array.isArray(mapping.refunds)
    ) {
      throw new Error("Invalid or duplicate order mapping.");
    }
    const requests = new Set();
    for (const refund of mapping.refunds) {
      if (
        refunds.get(refund?.sourceRefundId)?.orderId !== mapping.sourceOrderId ||
        refundMappings.has(refund.sourceRefundId) ||
        !targetId(refund.targetRequestId) ||
        requests.has(refund.targetRequestId)
      ) {
        throw new Error("Invalid or duplicate refund mapping.");
      }
      refundMappings.set(refund.sourceRefundId, refund.targetRequestId);
      requests.add(refund.targetRequestId);
    }
    orderMappings.set(mapping.sourceOrderId, mapping);
    mappedTargets.add(mapping.targetOrderId);
  }
  const actual = new Map();
  for (const target of targets) {
    if (!targetId(target?.orderId) || actual.has(target.orderId)) {
      throw new Error("Invalid or duplicate target order.");
    }
    actual.set(target.orderId, target);
  }
  const rows = [];
  const totals = new Map();
  for (const [sourceOrderId, sum] of sums) {
    const order = orders.get(sourceOrderId);
    const mapping = orderMappings.get(sourceOrderId);
    const target = mapping && actual.get(mapping.targetOrderId);
    const differences = [];
    if (!mapping) {
      differences.push("missing_order_mapping");
    } else if (!target) {
      differences.push("missing_target_order");
    } else {
      if (target.currency !== order.currency) {
        differences.push("currency");
      }
      if (!amount(target.refundedAmount) || BigInt(target.refundedAmount) !== sum) {
        differences.push("refunded_total");
      }
      if (!Array.isArray(target.refundHistory)) {
        differences.push("missing_refund_history");
      } else {
        const history = new Map();
        for (const entry of target.refundHistory) {
          if (
            !targetId(entry?.requestId) ||
            !amount(entry.amount) ||
            history.has(entry.requestId)
          ) {
            differences.push("invalid_refund_history");
            break;
          }
          history.set(entry.requestId, entry.amount);
        }
        const expectedRequests = new Set();
        for (const sourceRefundId of order.refs) {
          const request = refundMappings.get(sourceRefundId);
          if (!request) {
            differences.push("missing_refund_mapping");
          } else {
            expectedRequests.add(request);
            if (history.get(request) !== refunds.get(sourceRefundId).amount) {
              differences.push("refund_amount_or_missing_event");
            }
          }
        }
        if ([...history.keys()].some((key) => !expectedRequests.has(key))) {
          differences.push("extra_refund_event");
        }
      }
    }
    const total = totals.get(order.currency) ?? { source: 0n, matched: 0n };
    total.source += sum;
    if (!differences.length) {
      total.matched += sum;
    }
    totals.set(order.currency, total);
    rows.push({
      sourceOrderId,
      targetOrderId: mapping?.targetOrderId ?? null,
      differences: [...new Set(differences)],
    });
  }
  const extraTargetIds = [...actual.keys()].filter((id) => !mappedTargets.has(id));
  return {
    referenceVersion: snapshot.woocommerceVersion,
    canCutOver: false,
    matches: rows.every((row) => !row.differences.length) && !extraTargetIds.length,
    rows,
    extraTargetIds,
    totals: Object.fromEntries(
      [...totals].map(([currency, value]) => [
        currency,
        {
          source: String(value.source),
          matched: String(value.matched),
        },
      ]),
    ),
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
    const report = reconcileRefunds(...inputs);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate refund reconciliation inputs.\n");
    process.exitCode = 2;
  }
}

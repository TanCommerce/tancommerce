import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileOrders } from "./reconcile-orders.mjs";

function fixture() {
  const items = [{ variantId: "v1", quantity: 2, unitAmount: 125 }];
  return {
    plan: {
      referenceVersion: "11.4.1",
      orders: [
        { sourceOrderId: 1, sourceStatus: "processing", currency: "USD", total: 250, items },
      ],
      diagnostics: [{ sourceOrderId: 1, errors: [] }],
    },
    mappings: [
      {
        sourceOrderId: 1,
        sourceStatus: "processing",
        targetOrderId: "o1",
        expectedStatus: "processing",
      },
    ],
    targets: [
      {
        orderId: "o1",
        status: "processing",
        currency: "USD",
        amount: 250,
        refundedAmount: 0,
        fees: [],
        items: [{ ...items[0], refundedQuantity: 0 }],
      },
    ],
  };
}

void test("compares exact order lines and currency totals without authorizing cutover", () => {
  const { plan, mappings, targets } = fixture();
  const result = reconcileOrders(plan, mappings, targets);
  assert.equal(result.matches, true);
  assert.equal(result.canCutOver, false);
  assert.deepEqual(result.totals, { USD: { planned: "250", matched: "250" } });
});

void test("reconciles a bounded 11.4.2 order plan and reports its source version", () => {
  const { plan, mappings, targets } = fixture();
  plan.referenceVersion = "11.4.2";
  const result = reconcileOrders(plan, mappings, targets);
  assert.equal(result.matches, true);
  assert.equal(result.referenceVersion, "11.4.2");
  assert.equal(result.canCutOver, false);
});

void test("reports missing, extra and changed target records", () => {
  const { plan, mappings, targets } = fixture();
  targets[0].amount = 251;
  targets[0].items[0].quantity = 1;
  targets[0].refundedAmount = 1;
  targets.push({ orderId: "unexpected" });
  const result = reconcileOrders(plan, mappings, targets);
  assert.equal(result.matches, false);
  assert.deepEqual(result.rows[0].differences, ["amount", "refunds", "lines"]);
  assert.deepEqual(result.extraTargetIds, ["unexpected"]);
  assert.deepEqual(reconcileOrders(plan, [], []).rows[0].differences, ["missing_mapping"]);
  assert.deepEqual(reconcileOrders(plan, mappings, []).rows[0].differences, ["missing_target"]);
});

void test("rejects ambiguous identities, blocked plans and mismatched source statuses", () => {
  for (const mutate of [
    ({ plan }) => {
      plan.orders = null;
    },
    ({ plan }) => {
      plan.diagnostics[0].errors.push("unsupported");
    },
    ({ plan }) => {
      plan.diagnostics[0].sourceOrderId = 2;
    },
    ({ mappings }) => {
      mappings.push({ ...mappings[0] });
    },
    ({ mappings }) => {
      mappings[0].sourceStatus = "completed";
    },
    ({ targets }) => {
      targets.push({ ...targets[0] });
    },
  ]) {
    const data = fixture();
    mutate(data);
    assert.throws(() => reconcileOrders(data.plan, data.mappings, data.targets));
  }
});

void test("CLI distinguishes matching, different and invalid inputs", () => {
  const directory = mkdtempSync(join(tmpdir(), "order-reconciliation-"));
  try {
    const { plan, mappings, targets } = fixture();
    const files = ["plan.json", "mappings.json", "targets.json"].map((name) =>
      join(directory, name),
    );
    const cli = fileURLToPath(new URL("./reconcile-orders.mjs", import.meta.url));
    const write = () =>
      [plan, mappings, targets].forEach((value, index) =>
        writeFileSync(files[index], JSON.stringify(value)),
      );
    const run = () => spawnSync(process.execPath, [cli, ...files], { encoding: "utf8" });
    write();
    assert.equal(run().status, 0);
    targets[0].amount = 251;
    write();
    assert.equal(run().status, 1);
    writeFileSync(files[0], "{");
    assert.equal(run().status, 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

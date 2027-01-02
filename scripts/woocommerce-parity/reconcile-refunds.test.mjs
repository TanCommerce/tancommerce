import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reconcileRefunds } from "./reconcile-refunds.mjs";

function fixture() {
  const source = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2, JPY: 0 },
    orders: [
      { id: 1, currency: "USD", total: "20.00", refunds: [{ id: 11 }, { id: 12 }] },
      { id: 2, currency: "JPY", total: "500", refunds: [{ id: 13 }] },
      { id: 3, currency: "USD", total: "1.00", refunds: [] },
    ],
    refunds: [
      { orderId: 1, data: { id: 11, amount: "2.50" } },
      { orderId: 1, data: { id: 12, amount: "7.50" } },
      { orderId: 2, data: { id: 13, amount: "500" } },
    ],
  };
  const mappings = [
    {
      sourceOrderId: 1,
      targetOrderId: "order-a",
      refunds: [
        { sourceRefundId: 11, targetRequestId: "request-a" },
        { sourceRefundId: 12, targetRequestId: "request-b" },
      ],
    },
    {
      sourceOrderId: 2,
      targetOrderId: "order-b",
      refunds: [{ sourceRefundId: 13, targetRequestId: "request-c" }],
    },
  ];
  const targets = [
    {
      orderId: "order-a",
      currency: "USD",
      refundedAmount: 1000,
      refundHistory: [
        { requestId: "request-b", amount: 750 },
        { requestId: "request-a", amount: 250 },
      ],
    },
    {
      orderId: "order-b",
      currency: "JPY",
      refundedAmount: 500,
      refundHistory: [{ requestId: "request-c", amount: 500 }],
    },
  ];
  return { source, mappings, targets };
}

void test("matches explicit historical refund events and exact per-currency totals", () => {
  const { source, mappings, targets } = fixture();
  const result = reconcileRefunds(source, mappings, targets);
  assert.equal(result.matches, true);
  assert.equal(result.canCutOver, false);
  assert.deepEqual(result.totals, {
    USD: { source: "1000", matched: "1000" },
    JPY: { source: "500", matched: "500" },
  });
});

void test("reconciles 11.4.2 refund records and reports the source version", () => {
  const { source, mappings, targets } = fixture();
  source.woocommerceVersion = "11.4.2";
  const result = reconcileRefunds(source, mappings, targets);
  assert.equal(result.matches, true);
  assert.equal(result.referenceVersion, "11.4.2");
  assert.equal(result.canCutOver, false);
});

void test("detects missing, extra, changed and unverified target events", () => {
  const { source, mappings, targets } = fixture();
  targets[0].refundHistory[0].amount = 700;
  targets[0].refundHistory.push({ requestId: "unexpected", amount: 50 });
  delete targets[1].refundHistory;
  const result = reconcileRefunds(source, mappings, targets);
  assert.equal(result.matches, false);
  assert.deepEqual(result.rows[0].differences, [
    "refund_amount_or_missing_event",
    "extra_refund_event",
  ]);
  assert.deepEqual(result.rows[1].differences, ["missing_refund_history"]);
  mappings[0].refunds.pop();
  assert.ok(
    reconcileRefunds(source, mappings, targets).rows[0].differences.includes(
      "missing_refund_mapping",
    ),
  );
});

void test("rejects missing and cross-order source refunds, duplicates and excess amounts", () => {
  for (const change of [
    (source) => source.refunds.pop(),
    (source) => source.orders[2].refunds.push({ id: 11 }),
    (source) => source.refunds.push(structuredClone(source.refunds[0])),
    (source) => {
      source.refunds[0].data.amount = "21.00";
    },
    (source) => {
      source.refunds[0].data.amount = "2.501";
    },
  ]) {
    const { source, mappings, targets } = fixture();
    change(source);
    assert.throws(() => reconcileRefunds(source, mappings, targets));
  }
  const { source, mappings, targets } = fixture();
  mappings[0].refunds[1].targetRequestId = "request-a";
  assert.throws(() => reconcileRefunds(source, mappings, targets));
});

void test("CLI distinguishes match, mismatch and invalid input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tancommerce-refunds-"));
  try {
    const { source, mappings, targets } = fixture();
    const paths = ["source", "mappings", "targets"].map((name) => join(dir, name + ".json"));
    await Promise.all(
      [source, mappings, targets].map((value, index) =>
        writeFile(paths[index], JSON.stringify(value)),
      ),
    );
    const cli = fileURLToPath(new URL("./reconcile-refunds.mjs", import.meta.url));
    assert.equal(spawnSync(process.execPath, [cli, ...paths]).status, 0);
    targets[0].refundedAmount = 999;
    await writeFile(paths[2], JSON.stringify(targets));
    assert.equal(spawnSync(process.execPath, [cli, ...paths]).status, 1);
    await writeFile(paths[0], "invalid");
    assert.equal(spawnSync(process.execPath, [cli, ...paths]).status, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
